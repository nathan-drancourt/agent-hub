// Hooks PreToolUse et PermissionRequest de Claude Code lancés par l'Agent Hub.
//
// Claude Code protège les dossiers .claude : en mode -p, une écriture dans ~/.claude/<agent> est
// refusée quelles que soient les règles allow. Une même règle décide pour les deux événements :
//   - Write / Edit d'un fichier strictement dans AGENT_HUB_WRITE_DIR (liens symboliques résolus,
//     aucun segment « .. » écrit ni segment commençant par « . », pas de CLAUDE.md, CLAUDE.local.md,
//     package.json ni node_modules, extension parmi EXTENSIONS) ;
//   - Bash limité à une seule commande `node <script> [arguments]` dont le script est l'un de
//     AGENT_HUB_SCRIPTS (tableau JSON de chemins absolus) et dont chaque argument est une option
//     simple ou un chemin dans le dossier d'écriture (mêmes règles, extension contrôlée après -o/--out) ;
//   - Skill seulement pour un skill de AGENT_HUB_SKILLS (tableau JSON de noms).
// Sans AGENT_HUB_WRITE_DIR ni AGENT_HUB_SCRIPTS, aucune écriture ni Bash n'est permis.
//
// PreToolUse s'applique même quand une règle allow (par exemple les allowed-tools d'un skill)
// approuve déjà l'outil : il refuse explicitement tout le reste et n'imprime rien pour un appel permis.
// Il échoue fermé : entrée illisible ou erreur interne donnent le code 2, qui bloque l'appel.
// PermissionRequest n'imprime l'accord que pour un appel permis ; en cas de doute il n'imprime rien.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS = process.platform === 'win32';
const NOMS_INTERDITS = new Set(['claude.md', 'claude.local.md', 'package.json', 'node_modules']);
const EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.docx', '.pdf', '.html']);
const OPTION = /^--?[A-Za-z][A-Za-z0-9-]*$/;
const OPTIONS_SORTIE = new Set(['-o', '--out']);
/** Caractères qui ont un sens pour le shell hors de toute citation. */
const META_HORS_CITATION = new Set([...';&|<>()$`\\*?[]{}#!^"\'']);
/** Caractères interprétés à l'intérieur de guillemets doubles (bash et zsh). */
const META_GUILLEMETS = new Set([...'$`\\!']);

/** Chemin réel : liens résolus sur l'ancêtre existant le plus proche, cible d'un lien pendant comprise. */
function reel(p, profondeur = 0) {
  if (profondeur > 40) throw new Error('trop de liens');
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (err) {
    const absent = err.code === 'ENOENT' || err.code === 'ENOTDIR' || (WINDOWS && err.code === 'EINVAL');
    const parent = path.dirname(p);
    if (!absent || parent === p) throw err;
    return path.join(reel(parent, profondeur + 1), path.basename(p));
  }
  if (!st.isSymbolicLink()) return fs.realpathSync.native(p);
  try {
    return fs.realpathSync.native(p);
  } catch {
    // Lien pendant (ou boucle) : on suit la cible à la main, sans lui faire confiance.
    return reel(path.resolve(path.dirname(p), fs.readlinkSync(p)), profondeur + 1);
  }
}

/** Sous Windows, « .git. » désigne « .git » : points et espaces finaux retirés avant comparaison. */
const normaliser = (segment) => (WINDOWS ? segment.replace(/[. ]+$/, '') : segment).toLowerCase();

/** Vrai si le chemin écrit contient un segment « .. » (refusé avant toute résolution). */
function remonte(brut) {
  return brut.split(WINDOWS ? /[\\/]/ : '/').includes('..');
}

/**
 * Vrai si `brut` (déjà résolu en `absolu`) désigne un fichier permis : strictement sous le dossier
 * d'écriture une fois les liens résolus, sans segment caché ni nom réservé, et pour une cible
 * d'écriture avec une extension permise.
 */
function cheminPermis(brut, absolu, conf, cible) {
  if (remonte(brut)) return false;
  const rel = path.relative(conf.dossier, reel(absolu));
  if (rel === '' || path.isAbsolute(rel)) return false;
  // Sous Windows, « : » ouvre un flux alternatif.
  if (WINDOWS && rel.includes(':')) return false;
  const segments = rel.split(path.sep);
  if (segments[0] === '..') return false;
  for (const s of segments) {
    const n = normaliser(s);
    if (s.startsWith('.') || n.startsWith('.') || NOMS_INTERDITS.has(n)) return false;
  }
  return !cible || EXTENSIONS.has(path.extname(normaliser(segments.at(-1))));
}

function tableauJson(texte, nom) {
  const valeur = JSON.parse(texte ?? '');
  if (!Array.isArray(valeur) || !valeur.every((v) => typeof v === 'string')) throw new Error(`${nom} invalide`);
  return valeur;
}

/** Configuration lue dans l'environnement ; toute incohérence lève une erreur (échec fermé). */
function config(env) {
  const skills = tableauJson(env.AGENT_HUB_SKILLS, 'AGENT_HUB_SKILLS');
  if (env.AGENT_HUB_WRITE_DIR === undefined && env.AGENT_HUB_SCRIPTS === undefined) return { skills, ecriture: null };
  const dossier = env.AGENT_HUB_WRITE_DIR;
  const scripts = tableauJson(env.AGENT_HUB_SCRIPTS, 'AGENT_HUB_SCRIPTS');
  if (typeof dossier !== 'string' || !path.isAbsolute(dossier) || !scripts.every((s) => path.isAbsolute(s))) {
    throw new Error('AGENT_HUB_WRITE_DIR ou AGENT_HUB_SCRIPTS invalide');
  }
  const scriptsReels = [];
  for (const s of scripts) {
    try {
      scriptsReels.push(fs.realpathSync.native(s));
    } catch {
      // Script absent : simplement non autorisé.
    }
  }
  return { skills, ecriture: { dossier: fs.realpathSync.native(dossier), scripts: scriptsReels } };
}

/**
 * Découpe une commande en mots sans rien laisser au shell : refuse tout caractère spécial hors
 * citation, toute expansion entre guillemets doubles et tout « ~ » autre que « ~/ » en tête de mot.
 * Renvoie null si la commande n'est pas une suite de mots simples.
 */
function mots(commande) {
  const res = [];
  let mot = null;
  let i = 0;
  const controle = (x) => x.charCodeAt(0) < 0x20 || x.charCodeAt(0) === 0x7f;
  const ajouter = (texte) => {
    if (mot === null) mot = { texte: '', tilde: false };
    mot.texte += texte;
  };
  while (i < commande.length) {
    const c = commande[i];
    if (c === ' ' || c === '\t') {
      if (mot !== null) res.push(mot);
      mot = null;
      i++;
      continue;
    }
    if (controle(c)) return null;
    if (c === "'" || c === '"') {
      const fin = commande.indexOf(c, i + 1);
      if (fin === -1) return null;
      const contenu = commande.slice(i + 1, fin);
      if ([...contenu].some((x) => controle(x) || (c === '"' && META_GUILLEMETS.has(x)))) return null;
      ajouter(contenu);
      i = fin + 1;
      continue;
    }
    if (META_HORS_CITATION.has(c)) return null;
    if (c === '~') {
      // Seul « ~/ » en tête de mot est accepté (développé en dossier personnel).
      if (mot !== null || commande[i + 1] !== '/') return null;
      ajouter('~');
      mot.tilde = true;
      i++;
      continue;
    }
    // zsh remplace « =cmd » en tête de mot par le chemin de la commande.
    if (c === '=' && mot === null) return null;
    ajouter(c);
    i++;
  }
  if (mot !== null) res.push(mot);
  return res;
}

function resoudre(mot, cwd) {
  return mot.tilde ? path.join(os.homedir(), mot.texte.slice(2)) : path.resolve(cwd, mot.texte);
}

function bashPermis(commande, cwd, conf) {
  if (typeof commande !== 'string') return false;
  // Le script lit et écrit ses fichiers relatifs depuis cwd : il doit être le dossier d'écriture ou en dessous.
  const relCwd = path.relative(conf.dossier, reel(cwd));
  if (path.isAbsolute(relCwd) || relCwd.split(path.sep)[0] === '..') return false;
  const m = mots(commande);
  if (m === null || m.length < 2 || m[0].tilde || m[0].texte !== 'node') return false;
  const script = m[1];
  if (script.texte.startsWith('-')) return false;
  const scriptReel = fs.realpathSync.native(resoudre(script, cwd));
  if (!conf.scripts.some((s) => path.relative(s, scriptReel) === '')) return false;
  return m.slice(2).every((arg, i, args) => {
    if (arg.texte.startsWith('-')) return OPTION.test(arg.texte);
    const cible = i > 0 && OPTIONS_SORTIE.has(args[i - 1].texte);
    return cheminPermis(arg.texte, resoudre(arg, cwd), conf, cible);
  });
}

/** Décision de la règle : { permis, raison }. Lève une erreur si la configuration est inutilisable. */
function decider(entree, env) {
  const refus = (raison) => ({ permis: false, raison });
  const { tool_name: outil, tool_input: params, cwd } = entree;
  if (params === null || typeof params !== 'object') return refus('Paramètres absents.');
  const conf = config(env);
  if (outil === 'Skill') {
    const nom = typeof params.skill === 'string' ? params.skill : params.command;
    if (typeof nom !== 'string') return refus('Skill sans nom.');
    const court = nom.replace(/^\//, '');
    return conf.skills.includes(court) ? { permis: true } : refus(`Le skill ${court} n'est pas prévu pour cet agent.`);
  }
  if (outil !== 'Write' && outil !== 'Edit' && outil !== 'Bash') return refus(`L'outil ${outil} n'est pas permis.`);
  if (conf.ecriture === null) return refus("Cet agent n'a aucun dossier d'écriture.");
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return refus('Dossier courant inconnu.');
  if (outil === 'Bash') {
    return bashPermis(params.command, cwd, conf.ecriture)
      ? { permis: true }
      : refus('Seule une commande node <script autorisé> avec des fichiers du dossier de travail est permise.');
  }
  const fichier = params.file_path;
  // « ~ » pourrait être développé par l'outil et pas ici : refusé.
  if (typeof fichier !== 'string' || fichier === '' || fichier.startsWith('~')) return refus('Chemin de fichier invalide.');
  return cheminPermis(fichier, path.resolve(cwd, fichier), conf.ecriture, true)
    ? { permis: true }
    : refus("Écriture permise seulement dans le dossier de travail, fichiers .md .txt .json .csv .docx .pdf .html.");
}

function preToolUse(entree) {
  let verdict;
  try {
    verdict = decider(entree, process.env);
  } catch {
    process.stderr.write('Agent Hub : configuration du hook illisible, appel refusé.\n');
    process.exit(2);
  }
  if (!verdict.permis) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: verdict.raison },
    }));
  }
}

function permissionRequest(entree) {
  try {
    if (!['Write', 'Edit', 'Bash'].includes(entree.tool_name) || !decider(entree, process.env).permis) return;
  } catch {
    return;
  }
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
  }));
}

let entree;
try {
  entree = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (entree === null || typeof entree !== 'object') throw new Error('entrée invalide');
} catch {
  // Illisible : on ne sait même pas quel événement ; le code 2 bloque l'appel dans les deux cas.
  process.stderr.write('Agent Hub : entrée du hook illisible, appel refusé.\n');
  process.exit(2);
}
if (entree.hook_event_name === 'PreToolUse') preToolUse(entree);
else if (entree.hook_event_name === 'PermissionRequest') permissionRequest(entree);
