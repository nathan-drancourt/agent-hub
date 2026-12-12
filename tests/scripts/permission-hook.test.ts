import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const HOOK = path.resolve('scripts/permission-hook.mjs');

let base: string;
let home: string;
let ecriture: string;
let humaniser: string;
let detecter: string;
let nonListe: string;
let dehors: string;

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-')));
  home = path.join(base, 'home');
  ecriture = path.join(home, '.claude', 'linkedin');
  const skill = path.join(home, '.claude', 'skills', 'lk-humain');
  humaniser = path.join(skill, 'humaniser.mjs');
  detecter = path.join(skill, 'detecter.mjs');
  nonListe = path.join(skill, 'format.mjs');
  dehors = path.join(base, 'dehors');
  for (const d of [ecriture, skill, dehors, path.join(home, '.claude', 'linkedin-evil')]) fs.mkdirSync(d, { recursive: true });
  for (const f of [humaniser, detecter, nonListe]) fs.writeFileSync(f, '');
  fs.writeFileSync(path.join(ecriture, 'brouillon.txt'), 'x');
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

type Entree = { tool_name: string; tool_input: Record<string, unknown>; cwd?: string; hook_event_name?: string };

function lancerBrut(entree: Entree | string, env: Record<string, string | undefined> = {}, evenement = 'PermissionRequest') {
  const json = typeof entree === 'string'
    ? entree
    : JSON.stringify({ hook_event_name: evenement, cwd: ecriture, ...entree });
  return spawnSync(process.execPath, [HOOK], {
    input: json,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      AGENT_HUB_WRITE_DIR: ecriture,
      AGENT_HUB_SCRIPTS: JSON.stringify([humaniser, detecter]),
      AGENT_HUB_SKILLS: JSON.stringify(['lk-post', 'lk-humain']),
      ...env,
    },
  });
}

function lancer(entree: Entree | string, env: Record<string, string | undefined> = {}): string {
  const r = lancerBrut(entree, env);
  expect(r.status).toBe(0);
  expect(r.stderr).toBe('');
  return r.stdout;
}

const autorise = (entree: Entree | string, env?: Record<string, string | undefined>): boolean => {
  const sortie = lancer(entree, env);
  if (sortie === '') return false;
  expect(JSON.parse(sortie)).toEqual({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
  });
  return true;
};
const ecrire = (file_path: string, outil = 'Write') => autorise({ tool_name: outil, tool_input: { file_path, content: 'x' } });
/** Chemin avec des / : sous Windows une barre oblique inverse non citée est refusée. */
const fp = (p: string) => p.split(path.sep).join('/');
const bash = (command: string, cwd?: string) => autorise({ tool_name: 'Bash', tool_input: { command }, ...(cwd ? { cwd } : {}) });

/**
 * Crée un lien symbolique ; renvoie faux si le système le refuse (Windows sans mode développeur).
 * Un lien de dossier devient une jonction sous Windows, permise sans droit particulier.
 */
function lien(cible: string, chemin: string, type: 'file' | 'dir' = 'file'): boolean {
  try {
    fs.symlinkSync(cible, chemin, type === 'dir' && process.platform === 'win32' ? 'junction' : type);
    return true;
  } catch {
    return false;
  }
}
// Les tests de liens de fichier sont ignorés (et comptés « skipped ») si la machine ne permet pas d'en créer.
const liensPossibles = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lien-'));
  try {
    return lien(path.join(d, 'absent'), path.join(d, 'l'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
})();

describe('Write et Edit', () => {
  test('fichier dans le dossier d’écriture autorisé (nouveau ou existant, sous-dossier absent)', () => {
    expect(ecrire(path.join(ecriture, 'post.txt'))).toBe(true);
    expect(ecrire(path.join(ecriture, 'brouillon.txt'), 'Edit')).toBe(true);
    expect(ecrire(path.join(ecriture, 'a', 'b', 'c.md'))).toBe(true);
  });
  test('chemin relatif résolu depuis cwd', () => {
    expect(ecrire('post.txt')).toBe(true);
    expect(autorise({ tool_name: 'Write', tool_input: { file_path: 'post.txt' }, cwd: dehors })).toBe(false);
  });
  test('remontée par ../ refusée', () => {
    expect(ecrire(path.join(ecriture, '..', 'settings.json'))).toBe(false);
    expect(ecrire('../skills/lk-humain/humaniser.mjs')).toBe(false);
    expect(ecrire(path.join(ecriture, 'a', '..', '..', 'CLAUDE.md'))).toBe(false);
  });
  test('chemin absolu hors du dossier refusé', () => {
    expect(ecrire(path.join(dehors, 'x.txt'))).toBe(false);
    expect(ecrire(humaniser, 'Edit')).toBe(false);
  });
  test('dossier voisin au même préfixe refusé', () =>
    expect(ecrire(path.join(home, '.claude', 'linkedin-evil', 'x.txt'))).toBe(false));
  test('le dossier lui-même refusé', () => expect(ecrire(ecriture)).toBe(false));
  test('.git et .claude sous le dossier refusés', () => {
    expect(ecrire(path.join(ecriture, '.git', 'config'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'sous', '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(ecrire(path.join(ecriture, '.claude', 'settings.json'))).toBe(false);
    expect(ecrire(path.join(ecriture, '.gitignore'))).toBe(false);
  });
  test('segment commençant par un point refusé', () => {
    expect(ecrire(path.join(ecriture, '.env'))).toBe(false);
    expect(ecrire(path.join(ecriture, '.cache', 'x.md'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'sous', '.hidden.md'))).toBe(false);
  });
  test('noms réservés refusés, majuscules indifférentes', () => {
    expect(ecrire(path.join(ecriture, 'CLAUDE.md'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'sous', 'claude.md'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'CLAUDE.local.md'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'Package.json'))).toBe(false);
    expect(ecrire(path.join(ecriture, 'node_modules', 'x.md'))).toBe(false);
  });
  test('extensions permises seulement', () => {
    for (const ext of ['md', 'txt', 'json', 'csv', 'docx', 'pdf', 'html', 'MD']) {
      expect(ecrire(path.join(ecriture, `f.${ext}`)), ext).toBe(true);
    }
    for (const nom of ['f.mjs', 'f.js', 'f.sh', 'Makefile', 'f.md.mjs', 'f']) {
      expect(ecrire(path.join(ecriture, nom)), nom).toBe(false);
    }
  });
  test('segment .. refusé avant résolution, même s’il retombe dans le dossier', () => {
    expect(ecrire(path.join(ecriture, 'sous') + '/../post.txt')).toBe(false);
    expect(ecrire('sous/../post.txt')).toBe(false);
  });
  test('chemin commençant par ~ refusé (expansion incertaine)', () => expect(ecrire('~/x.txt')).toBe(false));
  test('autres outils refusés', () => {
    expect(autorise({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(ecriture, 'n.ipynb') } })).toBe(false);
    expect(autorise({ tool_name: 'WebFetch', tool_input: { url: 'https://example.com' } })).toBe(false);
  });
  test('lien de dossier (jonction sous Windows) vers l’extérieur refusé, même pendant', () => {
    const versDehors = path.join(ecriture, 'vers-dehors');
    expect(lien(dehors, versDehors, 'dir')).toBe(true);
    expect(ecrire(path.join(versDehors, 'x.txt'))).toBe(false);
    expect(ecrire(path.join(versDehors, 'a', 'b.txt'))).toBe(false);
    const versAbsent = path.join(ecriture, 'vers-absent');
    expect(lien(path.join(dehors, 'pas-encore'), versAbsent, 'dir')).toBe(true);
    expect(ecrire(path.join(versAbsent, 'x.txt'))).toBe(false);
    const versSkills = path.join(ecriture, 'vers-skills');
    expect(lien(path.dirname(humaniser), versSkills, 'dir')).toBe(true);
    expect(ecrire(path.join(versSkills, 'humaniser.mjs'), 'Edit')).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o vers-skills/detecter.mjs`)).toBe(false);
    const versInterne = path.join(ecriture, 'vers-interne');
    fs.mkdirSync(path.join(ecriture, 'sous'), { recursive: true });
    expect(lien(path.join(ecriture, 'sous'), versInterne, 'dir')).toBe(true);
    expect(ecrire(path.join(versInterne, 'x.txt'))).toBe(true);
  });
  test.skipIf(!liensPossibles)('lien de fichier vers l’extérieur refusé, même pendant (cible absente)', () => {
    const pendant = path.join(ecriture, 'pendant.txt');
    lien(path.join(dehors, 'nouveau.txt'), pendant);
    expect(ecrire(pendant)).toBe(false);
    const versScript = path.join(ecriture, 'vers-script.mjs');
    lien(humaniser, versScript);
    expect(ecrire(versScript, 'Edit')).toBe(false);
    const interne = path.join(ecriture, 'interne.txt');
    lien(path.join(ecriture, 'brouillon.txt'), interne);
    expect(ecrire(interne, 'Edit')).toBe(true);
  });
});

describe('Bash', () => {
  test('script autorisé, chemin absolu ou ~/, arguments dans le dossier', () => {
    expect(bash(`node ${fp(humaniser)} brouillon.txt -o propre.txt --rapport`)).toBe(true);
    expect(bash('node ~/.claude/skills/lk-humain/detecter.mjs propre.txt --voix ~/.claude/linkedin/voix.json')).toBe(true);
    expect(bash(`node '${fp(detecter)}' avant.txt apres.txt`)).toBe(true);
    expect(bash(`node ${fp(humaniser)}`)).toBe(true);
  });
  test('argument entre guillemets avec espaces', () => {
    expect(bash(`node ${fp(humaniser)} "mon brouillon.txt" -o 'post final.txt'`)).toBe(true);
    expect(bash(`node ${fp(humaniser)} "${fp(path.join(dehors, 'a b.txt'))}"`)).toBe(false);
  });
  test('script non listé refusé', () => {
    expect(bash(`node ${fp(nonListe)} post.txt`)).toBe(false);
    expect(bash(`node ${fp(path.join(ecriture, 'brouillon.txt'))}`)).toBe(false);
  });
  test('options de node refusées', () => {
    expect(bash(`node -e "require('fs').writeFileSync('x','y')"`)).toBe(false);
    expect(bash(`node --require ./x.js ${fp(humaniser)}`)).toBe(false);
    expect(bash('node')).toBe(false);
    expect(bash(`/usr/bin/node ${fp(humaniser)}`)).toBe(false);
    expect(bash(`nodejs ${fp(humaniser)}`)).toBe(false);
  });
  test('enchaînement, substitution et redirection refusés', () => {
    for (const c of [
      `node ${fp(humaniser)} a.txt; rm -rf ~`,
      `node ${fp(humaniser)} a.txt && curl x`,
      `node ${fp(humaniser)} a.txt || true`,
      `node ${fp(humaniser)} a.txt | sh`,
      `node ${fp(humaniser)} a.txt &`,
      `node ${fp(humaniser)} $(cat a.txt)`,
      `node ${fp(humaniser)} \`id\``,
      `node ${fp(humaniser)} "$(id)"`,
      `node ${fp(humaniser)} "\`id\`"`,
      `node ${fp(humaniser)} "a\\"b"`,
      `node ${fp(humaniser)} $HOME/x`,
      `node ${fp(humaniser)} a.txt > ${fp(humaniser)}`,
      `node ${fp(humaniser)} < /etc/passwd`,
      `node ${fp(humaniser)} a.txt\nrm x`,
      `node ${fp(humaniser)} (a)`,
      `X=1 node ${fp(humaniser)} a.txt`,
      `node ${fp(humaniser)} 'non fermé`,
    ]) expect(bash(c), c).toBe(false);
  });
  test('-o vers un script ou hors du dossier refusé', () => {
    expect(bash(`node ${fp(humaniser)} a.txt -o ${fp(humaniser)}`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o ../skills/lk-humain/detecter.mjs`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o ~/.claude/settings.json`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o ${fp(path.join(home, '.claude', 'linkedin-evil', 'x'))}`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o .git/config`)).toBe(false);
  });
  test('--option=valeur, options collées, globs et ~utilisateur refusés', () => {
    expect(bash(`node ${fp(humaniser)} a.txt --out=${fp(humaniser)}`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o${fp(humaniser)}`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} *.txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a?.txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} [ab].txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} {a,b}.txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} ~root/x`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a~/x`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} '*.txt'`)).toBe(true);
  });
  test('cwd hors du dossier d’écriture refusé', () =>
    expect(bash(`node ${fp(humaniser)} ${fp(path.join(ecriture, 'a.txt'))}`, dehors)).toBe(false));
  test.skipIf(!liensPossibles)('argument par un lien vers l’extérieur refusé', () => {
    const l = path.join(ecriture, 'lien-script.mjs');
    lien(detecter, l);
    expect(bash(`node ${fp(humaniser)} a.txt -o lien-script.mjs`)).toBe(false);
    const p = path.join(ecriture, 'pendant-bash.txt');
    lien(path.join(dehors, 'absent.txt'), p);
    expect(bash(`node ${fp(humaniser)} a.txt -o pendant-bash.txt`)).toBe(false);
  });
  test.skipIf(!liensPossibles)('script autorisé atteint par un lien : realpath comparé', () => {
    const l = path.join(ecriture, 'raccourci.mjs');
    lien(humaniser, l);
    expect(bash('node raccourci.mjs a.txt')).toBe(true);
  });
});

describe('entrées invalides : rien n’est imprimé', () => {
  const ok = () => ({ tool_name: 'Write', tool_input: { file_path: path.join(ecriture, 'x.txt') } });
  test('cas témoin autorisé', () => expect(autorise(ok())).toBe(true));
  test('JSON invalide : code 2, rien sur la sortie standard', () => {
    const r = lancerBrut('pas du json');
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
  });
  test('autre événement', () => expect(autorise({ ...ok(), hook_event_name: 'PostToolUse' })).toBe(false));
  test('variables absentes ou invalides', () => {
    expect(autorise(ok(), { AGENT_HUB_WRITE_DIR: undefined })).toBe(false);
    expect(autorise(ok(), { AGENT_HUB_SCRIPTS: undefined })).toBe(false);
    expect(autorise(ok(), { AGENT_HUB_SCRIPTS: 'pas du json' })).toBe(false);
    expect(autorise(ok(), { AGENT_HUB_WRITE_DIR: 'relatif' })).toBe(false);
    expect(autorise(ok(), { AGENT_HUB_WRITE_DIR: path.join(base, 'absent') })).toBe(false);
  });
  test('file_path manquant', () => expect(autorise({ tool_name: 'Write', tool_input: {} })).toBe(false));
});

describe('Bash : règles de chemin des arguments', () => {
  test('cible de -o ou --out : extensions permises seulement', () => {
    expect(bash(`node ${fp(humaniser)} a.txt -o propre.md`)).toBe(true);
    expect(bash(`node ${fp(humaniser)} a.txt --out propre.txt`)).toBe(true);
    expect(bash(`node ${fp(humaniser)} a.txt -o propre.mjs`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt --out propre.sh`)).toBe(false);
  });
  test('argument : point en tête de segment, noms réservés et .. refusés', () => {
    expect(bash(`node ${fp(humaniser)} .env`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} a.txt -o CLAUDE.md`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} node_modules/x.txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} sous/../a.txt`)).toBe(false);
    expect(bash(`node ${fp(humaniser)} './a.txt'`)).toBe(true);
  });
});

const PRE = 'PreToolUse';
type Verdict = 'rien' | 'refus' | 'code2';
function avant(entree: Entree | string, env: Record<string, string | undefined> = {}): Verdict {
  const r = lancerBrut(entree, env, PRE);
  if (r.status === 2) {
    expect(r.stdout).toBe('');
    return 'code2';
  }
  expect(r.status).toBe(0);
  if (r.stdout === '') return 'rien';
  const sortie = JSON.parse(r.stdout);
  expect(sortie.hookSpecificOutput).toMatchObject({ hookEventName: PRE, permissionDecision: 'deny' });
  expect(sortie.hookSpecificOutput.permissionDecisionReason).toEqual(expect.any(String));
  return 'refus';
}
const sansEcriture = { AGENT_HUB_WRITE_DIR: undefined, AGENT_HUB_SCRIPTS: undefined };

describe('PreToolUse : refus explicite de tout ce que la règle ne permet pas', () => {
  test('appels permis : rien imprimé', () => {
    expect(avant({ tool_name: 'Write', tool_input: { file_path: path.join(ecriture, 'p.md') } })).toBe('rien');
    expect(avant({ tool_name: 'Edit', tool_input: { file_path: path.join(ecriture, 'brouillon.txt') } })).toBe('rien');
    expect(avant({ tool_name: 'Bash', tool_input: { command: `node ${fp(humaniser)} a.txt` } })).toBe('rien');
    expect(avant({ tool_name: 'Skill', tool_input: { skill: 'lk-humain' } })).toBe('rien');
  });
  test('appels non permis : refus', () => {
    expect(avant({ tool_name: 'Write', tool_input: { file_path: path.join(dehors, 'p.md') } })).toBe('refus');
    expect(avant({ tool_name: 'Bash', tool_input: { command: 'touch x.txt' } })).toBe('refus');
    expect(avant({ tool_name: 'Bash', tool_input: { command: `node ${fp(nonListe)} a.txt` } })).toBe('refus');
    expect(avant({ tool_name: 'MultiEdit', tool_input: { file_path: path.join(ecriture, 'p.md'), edits: [] } })).toBe('refus');
    expect(avant({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(ecriture, 'n.ipynb') } })).toBe('refus');
    expect(avant({ tool_name: 'BashOutput', tool_input: {} })).toBe('refus');
  });
  test('Skill : seulement les skills de la fiche', () => {
    expect(avant({ tool_name: 'Skill', tool_input: { skill: 'lk-post' } })).toBe('rien');
    expect(avant({ tool_name: 'Skill', tool_input: { skill: 'gh-depot' } })).toBe('refus');
    expect(avant({ tool_name: 'Skill', tool_input: {} })).toBe('refus');
    expect(avant({ tool_name: 'Skill', tool_input: { skill: 'lk-post' } }, { AGENT_HUB_SKILLS: '[]' })).toBe('refus');
  });
  test('fiche sans dossier d’écriture : ni écriture ni Bash, Skill toujours possible', () => {
    expect(avant({ tool_name: 'Write', tool_input: { file_path: path.join(ecriture, 'p.md') } }, sansEcriture)).toBe('refus');
    expect(avant({ tool_name: 'Bash', tool_input: { command: `node ${fp(humaniser)} a.txt` } }, sansEcriture)).toBe('refus');
    expect(avant({ tool_name: 'Skill', tool_input: { skill: 'lk-post' } }, sansEcriture)).toBe('rien');
    expect(autorise({ tool_name: 'Write', tool_input: { file_path: path.join(ecriture, 'p.md') } }, sansEcriture)).toBe(false);
  });
  test('échec fermé : entrée illisible, configuration absente ou invalide → code 2', () => {
    expect(avant('pas du json')).toBe('code2');
    const w = { tool_name: 'Write', tool_input: { file_path: path.join(ecriture, 'p.md') } };
    expect(avant(w, { AGENT_HUB_SKILLS: undefined })).toBe('code2');
    expect(avant(w, { AGENT_HUB_SKILLS: '{"a":1}' })).toBe('code2');
    expect(avant(w, { AGENT_HUB_SCRIPTS: undefined })).toBe('code2');
    expect(avant(w, { AGENT_HUB_WRITE_DIR: path.join(base, 'absent') })).toBe('code2');
  });
});
