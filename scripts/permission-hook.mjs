// Hook PermissionRequest de Claude Code lancé par l'Agent Hub.
//
// Claude Code protège les dossiers .claude : en mode -p, une écriture dans ~/.claude/<agent> est
// refusée quelles que soient les règles allow. Ce hook est appelé quand une demande de permission
// apparaîtrait et n'accorde que :
//   - Write / Edit d'un fichier strictement dans AGENT_HUB_WRITE_DIR (liens symboliques résolus,
//     aucun segment .git ni .claude sous ce dossier) ;
//   - Bash limité à une seule commande `node <script> [arguments]` dont le script est l'un de
//     AGENT_HUB_SCRIPTS (tableau JSON de chemins absolus) et dont chaque argument est une option
//     simple ou un chemin dans le dossier d'écriture.
// Dans tous les autres cas (entrée illisible, configuration absente, doute), il n'imprime rien :
// la demande reste refusée.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ACCORD = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
});
const WINDOWS = process.platform === 'win32';
const SEGMENTS_INTERDITS = new Set(['.git', '.claude']);
const OPTION = /^--?[A-Za-z][A-Za-z0-9-]*$/;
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

/** Vrai si `enfant` est strictement sous `parent`, sans segment .git ni .claude entre les deux. */
function strictementDans(enfant, parent) {
  const rel = path.relative(parent, enfant);
  if (rel === '' || path.isAbsolute(rel)) return false;
  const segments = rel.split(path.sep);
  if (segments[0] === '..') return false;
  // Sous Windows, « .git. » désigne « .git » et « : » ouvre un flux alternatif.
  if (WINDOWS && rel.includes(':')) return false;
  return !segments.some((s) => SEGMENTS_INTERDITS.has((WINDOWS ? s.replace(/[. ]+$/, '') : s).toLowerCase()));
}

function memeChemin(a, b) {
  return path.relative(a, b) === '';
}

function config(env) {
  const dossier = env.AGENT_HUB_WRITE_DIR;
  const scripts = JSON.parse(env.AGENT_HUB_SCRIPTS ?? '');
  if (typeof dossier !== 'string' || !path.isAbsolute(dossier)) return null;
  if (!Array.isArray(scripts) || !scripts.every((s) => typeof s === 'string' && path.isAbsolute(s))) return null;
  const scriptsReels = [];
  for (const s of scripts) {
    try {
      scriptsReels.push(fs.realpathSync.native(s));
    } catch {
      // Script absent : simplement non autorisé.
    }
  }
  return { dossier: fs.realpathSync.native(dossier), scripts: scriptsReels };
}

function dansEcriture(chemin, conf) {
  return strictementDans(reel(chemin), conf.dossier);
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
  const ajouter = (texte) => {
    if (mot === null) mot = { texte: '', tilde: false };
    mot.texte += texte;
  };
  while (i < commande.length) {
    const c = commande[i];
    const code = c.charCodeAt(0);
    if (c === ' ' || c === '\t') {
      if (mot !== null) res.push(mot);
      mot = null;
      i++;
      continue;
    }
    if (code < 0x20 || code === 0x7f) return null;
    if (c === "'") {
      const fin = commande.indexOf("'", i + 1);
      if (fin === -1) return null;
      const contenu = commande.slice(i + 1, fin);
      if ([...contenu].some((x) => x.charCodeAt(0) < 0x20 || x.charCodeAt(0) === 0x7f)) return null;
      ajouter(contenu);
      i = fin + 1;
      continue;
    }
    if (c === '"') {
      const fin = commande.indexOf('"', i + 1);
      if (fin === -1) return null;
      const contenu = commande.slice(i + 1, fin);
      if ([...contenu].some((x) => META_GUILLEMETS.has(x) || x.charCodeAt(0) < 0x20 || x.charCodeAt(0) === 0x7f)) return null;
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

function bashAutorise(commande, cwd, conf) {
  if (typeof commande !== 'string') return false;
  // Le script lit et écrit ses fichiers relatifs depuis cwd : il doit être le dossier d'écriture ou en dessous.
  const cwdReel = reel(cwd);
  if (!memeChemin(cwdReel, conf.dossier) && !strictementDans(cwdReel, conf.dossier)) return false;
  const m = mots(commande);
  if (m === null || m.length < 2 || m[0].tilde || m[0].texte !== 'node') return false;
  const script = m[1];
  if (script.texte.startsWith('-')) return false;
  const scriptReel = fs.realpathSync.native(resoudre(script, cwd));
  if (!conf.scripts.some((s) => memeChemin(s, scriptReel))) return false;
  return m.slice(2).every((arg) => {
    if (arg.texte.startsWith('-')) return OPTION.test(arg.texte);
    return dansEcriture(resoudre(arg, cwd), conf);
  });
}

function decider(entree, env) {
  if (entree === null || typeof entree !== 'object' || entree.hook_event_name !== 'PermissionRequest') return false;
  const { tool_name: outil, tool_input: params, cwd } = entree;
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || params === null || typeof params !== 'object') return false;
  const conf = config(env);
  if (conf === null) return false;
  if (outil === 'Write' || outil === 'Edit') {
    const fichier = params.file_path;
    // « ~ » pourrait être développé par l'outil et pas ici : refusé.
    if (typeof fichier !== 'string' || fichier === '' || fichier.startsWith('~')) return false;
    return dansEcriture(path.resolve(cwd, fichier), conf);
  }
  if (outil === 'Bash') return bashAutorise(params.command, cwd, conf);
  return false;
}

try {
  if (decider(JSON.parse(fs.readFileSync(0, 'utf8')), process.env)) process.stdout.write(ACCORD);
} catch {
  // Toute erreur laisse la demande refusée.
}
