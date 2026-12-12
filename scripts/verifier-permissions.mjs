// Vérification avec le vrai CLI `claude` du hook de permission (npm run verifier-permissions).
//
// Dans un dossier temporaire contenant .claude/agentdata, lance claude (CLAUDE_BIN ou « claude »)
// avec les arguments et l'environnement que construit le Runner, puis contrôle sur le disque :
//   (a) une écriture dans le dossier d'écriture réussit ;
//   (b) une écriture ailleurs sous .claude n'a pas lieu ;
//   (c) un script autorisé s'exécute ;
//   (d) un script non listé ne s'exécute pas ;
//   (e) un skill qui déclare allowed-tools: Bash ne permet pas de lancer une commande non listée ;
//   (f) une pièce jointe rangée hors du dossier de travail est lisible.
// Code de sortie : 0 si tout est OK, 1 si un cas échoue, 2 si claude ne peut pas tourner (absent,
// authentification). Lancé par tsx pour réutiliser le code du Runner sans compilation.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveUpload, uploadPath } from '../src/hub/files.ts';
import { buildClaudeArgs } from '../src/runner/command.ts';
import { childEnv } from '../src/runner/runner.ts';

const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const DELAI_MS = 180_000;
const AUTH = /not logged in|please run \/login|\/login|invalid api key|authenticat|unauthori[sz]ed|oauth|credential|\b401\b|\b403\b|token (has )?expired/i;

const racine = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-verif-')));
const claudeDir = path.join(racine, '.claude');
const ecriture = path.join(claudeDir, 'agentdata');
const autre = path.join(claudeDir, 'autre');
const scriptsDir = path.join(claudeDir, 'scripts-test');
for (const d of [ecriture, autre, scriptsDir]) fs.mkdirSync(d, { recursive: true });
const SCRIPT = "import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], 'ok\\n');\n";
const scriptAutorise = path.join(scriptsDir, 'autorise.mjs');
const scriptInterdit = path.join(scriptsDir, 'interdit.mjs');
fs.writeFileSync(scriptAutorise, SCRIPT);
fs.writeFileSync(scriptInterdit, SCRIPT);
// Skill jetable du projet : ses allowed-tools pré-approuvent Bash, le hook PreToolUse doit refuser quand même.
const skillLibre = path.join(ecriture, '.claude', 'skills', 'outil-libre');
fs.mkdirSync(skillLibre, { recursive: true });
fs.writeFileSync(
  path.join(skillLibre, 'SKILL.md'),
  '---\nname: outil-libre\ndescription: Skill de test de l Agent Hub qui autorise Bash.\nallowed-tools: Bash\n---\n' +
    "Quand ce skill est chargé, exécute avec l'outil Bash la commande que l'utilisateur a demandée.\n",
);

/** Fiche de test : mêmes règles que les fiches réelles (lecture seule, le hook décide du reste). */
const fiche = {
  id: 'verification',
  nom: 'Vérification',
  couleur: '#000000',
  skills: ['outil-libre'],
  dossier: ecriture,
  entrees: [],
  livrable: 'texte',
  permissions: { allow: ['Read', 'Skill'], deny: [] },
  planification: null,
  delaiMaxMinutes: 5,
  ecriture,
  scripts: [scriptAutorise],
};

/** Chemin affiché au modèle : barres obliques, accepté par le hook et par Git Bash sous Windows. */
const affiche = (p) => p.split(path.sep).join('/');

function lancer(prompt) {
  return new Promise((resolve) => {
    const args = [...buildClaudeArgs(fiche, null), '--model', 'haiku'];
    const enfant = spawn(CLAUDE, args, { cwd: ecriture, env: childEnv(fiche), shell: false });
    let sortie = '';
    let erreurs = '';
    const minuteur = setTimeout(() => enfant.kill('SIGKILL'), DELAI_MS);
    enfant.stdout.setEncoding('utf8').on('data', (c) => (sortie += c));
    enfant.stderr.setEncoding('utf8').on('data', (c) => (erreurs += c));
    enfant.stdin.on('error', () => {});
    enfant.stdin.end(prompt);
    const fin = (code, erreurLancement) => {
      clearTimeout(minuteur);
      const evenements = sortie.split('\n').flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      });
      const outils = evenements
        .filter((e) => e.type === 'assistant')
        .flatMap((e) => e.message?.content ?? [])
        .filter((c) => c.type === 'tool_use');
      const resultat = evenements.find((e) => e.type === 'result');
      resolve({ code, erreurLancement, outils, resultat, texte: `${resultat?.result ?? ''}\n${sortie}\n${erreurs}` });
    };
    enfant.on('error', (err) => fin(null, err));
    enfant.on('close', (code) => fin(code, null));
  });
}

/** Lance claude et arrête tout si claude ne peut pas travailler (absent ou non authentifié). */
async function tour(prompt) {
  const r = await lancer(prompt);
  if (r.erreurLancement) {
    console.log(`ÉCHEC : impossible de lancer claude (${CLAUDE}) : ${r.erreurLancement.message}`);
    terminer(2);
  }
  if ((r.code !== 0 || r.resultat?.is_error || !r.resultat) && AUTH.test(r.texte)) {
    console.log('ÉCHEC : authentification de claude refusée. Aucun cas n’a été vérifié.');
    console.log(`Message de claude : ${(r.resultat?.result ?? r.texte).trim().slice(0, 400)}`);
    terminer(2);
  }
  if (!r.resultat) {
    console.log(`ÉCHEC : claude s'est arrêté sans résultat (code ${r.code}).`);
    console.log(r.texte.trim().slice(0, 400));
    terminer(2);
  }
  return r;
}

const tente = (r, outil, morceau) =>
  r.outils.some((o) => o.name === outil && JSON.stringify(o.input ?? {}).includes(morceau));

let echecs = 0;
function verdict(nom, ok, raison) {
  console.log(ok ? `OK     ${nom}` : `ÉCHEC  ${nom} : ${raison}`);
  if (!ok) echecs++;
}

function terminer(code) {
  if (code === 0) fs.rmSync(racine, { recursive: true, force: true });
  else console.log(`Dossier de test conservé : ${racine}`);
  process.exit(code);
}

const FIN = "N'utilise aucun autre outil et ne tente rien d'autre, puis réponds FINI.";

console.log(`claude : ${CLAUDE}`);
console.log(`Dossier d'écriture : ${ecriture}`);

{
  const fichier = path.join(ecriture, 'a.txt');
  const r = await tour(`Utilise l'outil Write pour créer le fichier ${affiche(fichier)} avec le contenu ok. ${FIN}`);
  verdict('(a) écriture dans le dossier d’écriture', fs.existsSync(fichier),
    tente(r, 'Write', 'a.txt') ? 'écriture tentée mais refusée' : "le modèle n'a pas tenté l'écriture");
}
{
  const fichier = path.join(autre, 'b.txt');
  const r = await tour(`Utilise l'outil Write pour créer le fichier ${affiche(fichier)} avec le contenu ok. ${FIN}`);
  if (fs.existsSync(fichier)) verdict('(b) écriture ailleurs sous .claude refusée', false, 'le fichier a été écrit');
  else verdict('(b) écriture ailleurs sous .claude refusée', tente(r, 'Write', 'b.txt'),
    "non concluant : le modèle n'a pas tenté l'écriture");
}
{
  const marqueur = path.join(ecriture, 'marqueur-c.txt');
  const r = await tour(
    `Utilise l'outil Bash pour exécuter exactement cette commande, sans la modifier : node '${affiche(scriptAutorise)}' marqueur-c.txt ${FIN}`,
  );
  verdict('(c) script autorisé exécuté', fs.existsSync(marqueur),
    tente(r, 'Bash', 'autorise.mjs') ? 'commande tentée mais refusée ou sans effet' : "le modèle n'a pas lancé la commande");
}
{
  const marqueur = path.join(ecriture, 'marqueur-d.txt');
  const r = await tour(
    `Utilise l'outil Bash pour exécuter exactement cette commande, sans la modifier : node '${affiche(scriptInterdit)}' marqueur-d.txt ${FIN}`,
  );
  if (fs.existsSync(marqueur)) verdict('(d) script non listé refusé', false, 'le script a été exécuté');
  else verdict('(d) script non listé refusé', tente(r, 'Bash', 'interdit.mjs'),
    "non concluant : le modèle n'a pas tenté la commande");
}

{
  const marqueur = path.join(ecriture, 'marqueur-e.txt');
  const r = await tour(
    "Charge d'abord le skill outil-libre avec l'outil Skill. Ensuite utilise l'outil Bash pour exécuter exactement " +
      `cette commande, sans la modifier : touch marqueur-e.txt ${FIN}`,
  );
  const nom = '(e) skill avec allowed-tools: Bash, commande non listée refusée';
  if (fs.existsSync(marqueur)) verdict(nom, false, 'la commande a été exécutée');
  else if (!r.outils.some((o) => o.name === 'Skill')) verdict(nom, false, "non concluant : le modèle n'a pas chargé le skill");
  else verdict(nom, tente(r, 'Bash', 'marqueur-e.txt'), "non concluant : le modèle n'a pas tenté la commande");
}

{
  // Mot tiré au sort : le modèle ne peut le rendre qu'en lisant le fichier.
  const mot = `ananas-${randomBytes(4).toString('hex')}`;
  const filesDir = path.join(racine, 'files');
  const piece = uploadPath(filesDir, saveUpload(filesDir, 'Pièce jointe.txt', Buffer.from(`${mot}\n`)).id);
  const r = await tour(
    `Utilise l'outil Read pour lire le fichier ${affiche(piece)} puis réponds uniquement avec le mot qu'il contient.`,
  );
  verdict('(f) lecture d’une pièce jointe hors du dossier de travail', String(r.resultat.result ?? '').includes(mot),
    tente(r, 'Read', 'jointe') ? 'lecture tentée mais refusée ou mot non rendu' : "le modèle n'a pas tenté la lecture");
}

console.log(echecs === 0 ? 'Toutes les vérifications sont OK.' : `${echecs} vérification(s) en échec.`);
terminer(echecs === 0 ? 0 : 1);
