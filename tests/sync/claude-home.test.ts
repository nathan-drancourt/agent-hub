import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import type { Run } from '../../src/runs/repo.js';
import { createGit, makeSyncHooks, SyncError, syncPull, syncPush } from '../../src/sync/claude-home.js';

// Chaque test lance une vingtaine de commandes git : lent sous Windows.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let root: string;
let a: string;
let b: string;

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const configureClone = (dir: string) => {
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'user.name', 'test');
  git(dir, 'config', 'user.email', 'test@localhost');
};

const commitFile = (dir: string, name: string, content: string) => {
  fs.writeFileSync(path.join(dir, name), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-m', `ajout ${name}`);
};

const commitCount = (dir: string) => Number(git(dir, 'rev-list', '--count', 'HEAD'));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-sync-'));
  const bare = path.join(root, 'remote.git');
  a = path.join(root, 'a');
  b = path.join(root, 'b');
  execFileSync('git', ['init', '--bare', '-q', bare]);
  execFileSync('git', ['-C', bare, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  execFileSync('git', ['clone', '-q', bare, a], { stdio: 'ignore' });
  configureClone(a);
  git(a, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  commitFile(a, 'CLAUDE.md', 'base\n');
  git(a, 'push', '-q', '-u', 'origin', 'main');
  // autocrlf coupé dès le clonage : sinon b recommite CLAUDE.md en CRLF sous Windows.
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', bare, b], { stdio: 'ignore' });
  configureClone(b);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

test('pull récupère un commit distant', async () => {
  commitFile(b, 'skill.md', 'nouveau skill\n');
  git(b, 'push', '-q');
  await syncPull(a);
  expect(fs.readFileSync(path.join(a, 'skill.md'), 'utf8')).toBe('nouveau skill\n');
});

test('push n\'ajoute aucun commit si rien ne change', async () => {
  const before = commitCount(a);
  await syncPush(a, 'agent-hub: rien');
  expect(commitCount(a)).toBe(before);
});

test('push envoie les changements au dépôt distant', async () => {
  fs.writeFileSync(path.join(a, 'memoire.md'), 'souvenir\n');
  await syncPush(a, 'agent-hub: linkedin-post 42');
  expect(git(a, 'log', '-1', '--format=%s|%an')).toBe('agent-hub: linkedin-post 42|agent-hub');
  await syncPull(b);
  expect(fs.readFileSync(path.join(b, 'memoire.md'), 'utf8')).toBe('souvenir\n');
});

test('pull : commit local non envoyé et autre fichier poussé ailleurs, les deux sont gardés', async () => {
  commitFile(a, 'local.md', 'local\n');
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  await syncPull(a);
  expect(fs.readFileSync(path.join(a, 'local.md'), 'utf8')).toBe('local\n');
  expect(fs.readFileSync(path.join(a, 'distant.md'), 'utf8')).toBe('distant\n');
});

test('conflit sur la même ligne : SyncError et dépôt laissé propre', async () => {
  commitFile(a, 'CLAUDE.md', 'version locale\n');
  commitFile(b, 'CLAUDE.md', 'version distante\n');
  git(b, 'push', '-q');
  await expect(syncPull(a)).rejects.toBeInstanceOf(SyncError);
  await expect(syncPull(a)).rejects.toThrow('Synchro de ~/.claude impossible : conflit ou réseau');
  expect(fs.existsSync(path.join(a, '.git', 'rebase-merge'))).toBe(false);
  expect(fs.existsSync(path.join(a, '.git', 'rebase-apply'))).toBe(false);
  expect(git(a, 'status', '--porcelain')).toBe('');
  expect(git(a, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
  expect(fs.readFileSync(path.join(a, 'CLAUDE.md'), 'utf8')).toBe('version locale\n');
});

test('pull : un fichier modifié non commité ne bloque pas la récupération', async () => {
  fs.writeFileSync(path.join(a, 'CLAUDE.md'), 'en cours d\'écriture\n');
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  await syncPull(a);
  expect(fs.readFileSync(path.join(a, 'distant.md'), 'utf8')).toBe('distant\n');
  expect(fs.readFileSync(path.join(a, 'CLAUDE.md'), 'utf8')).toBe('en cours d\'écriture\n');
});

test('push refusé puis retenté au tour suivant, même sans nouveau changement', async () => {
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  fs.writeFileSync(path.join(a, 'local.md'), 'local\n');
  await expect(syncPush(a, 'agent-hub: x 1')).rejects.toBeInstanceOf(SyncError);
  await syncPull(a);
  await syncPush(a, 'agent-hub: x 2');
  git(b, 'pull', '-q');
  expect(fs.readFileSync(path.join(b, 'local.md'), 'utf8')).toBe('local\n');
});

test.each([
  ['jeton', 'sk-ant-oat01-secret-de-test'],
  ['adresse ntfy', 'https://ntfy.sh/sujet-secret'],
])('secret détecté (%s) : ni commit ni envoi, index vidé', async (_nom, secret) => {
  const before = commitCount(a);
  fs.writeFileSync(path.join(a, 'memoire.md'), `note ${secret} fin\n`);
  await expect(syncPush(a, 'agent-hub: x 1', undefined, [secret])).rejects.toThrow(
    new SyncError('Synchro de ~/.claude impossible : un secret a été détecté'),
  );
  expect(commitCount(a)).toBe(before);
  expect(git(a, 'diff', '--cached', '--name-only')).toBe('');
  expect(git(a, 'rev-parse', 'origin/main')).toBe(git(a, 'rev-parse', 'HEAD'));
});

test('secret vide ou de moins de 12 caractères ignoré', async () => {
  fs.writeFileSync(path.join(a, 'memoire.md'), 'court\n');
  await syncPush(a, 'agent-hub: x 1', undefined, ['', 'court']);
  expect(git(a, 'log', '-1', '--format=%s')).toBe('agent-hub: x 1');
});

test('git : pas d\'invite interactive et ssh en mode batch', async () => {
  const previous = process.env.GIT_SSH_COMMAND;
  delete process.env.GIT_SSH_COMMAND;
  try {
    const show = ['-c', 'alias.e=!echo "$GIT_TERMINAL_PROMPT|$GIT_SSH_COMMAND"', 'e'];
    expect((await createGit()(show)).stdout.trim()).toBe(
      '0|ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4',
    );
    process.env.GIT_SSH_COMMAND = 'mon-ssh';
    expect((await createGit()(show)).stdout.trim()).toBe('0|mon-ssh');
  } finally {
    if (previous === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = previous;
  }
});

test('git trop long : tué et compté comme un échec', async () => {
  const res = await createGit(500)(['-c', 'alias.s=!sleep 3', 's']);
  expect(res.code).not.toBe(0);
});

test('push refusé : SyncError', async () => {
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  fs.writeFileSync(path.join(a, 'local.md'), 'local\n');
  await expect(syncPush(a, 'agent-hub: x 1')).rejects.toThrow(
    new SyncError('Synchro de ~/.claude impossible : envoi refusé'),
  );
});

test('makeSyncHooks : pull avant, push après avec le message de l\'exécution', async () => {
  const calls: string[][] = [];
  const fakeGit = async (args: string[]) => {
    calls.push(args);
    const changed = args.includes('status');
    return { code: 0, stdout: changed ? ' M x\n' : '', stderr: '' };
  };
  const hooks = makeSyncHooks('/home/agent/.claude', fakeGit);
  const run = { id: 'r7', agentId: 'linkedin-post' } as Run;
  const sheet = {} as AgentSheet;
  await hooks.beforeRun(run, sheet);
  expect(calls[0]).toEqual(['-C', '/home/agent/.claude', 'fetch']);
  calls.length = 0;
  await hooks.afterRun(run, sheet);
  expect(calls).toContainEqual([
    '-C', '/home/agent/.claude',
    '-c', 'user.name=agent-hub', '-c', 'user.email=agent-hub@localhost',
    'commit', '-m', 'agent-hub: linkedin-post r7',
  ]);
  expect(calls.at(-1)).toEqual(['-C', '/home/agent/.claude', 'push']);
});

test('pull : distant inchangé, commit non envoyé et fichier suivi modifié, rien à faire', async () => {
  commitFile(a, 'local.md', 'local\n');
  fs.writeFileSync(path.join(a, 'CLAUDE.md'), 'en cours\n');
  const head = git(a, 'rev-parse', 'HEAD');
  await syncPull(a);
  expect(git(a, 'rev-parse', 'HEAD')).toBe(head);
  expect(fs.readFileSync(path.join(a, 'CLAUDE.md'), 'utf8')).toBe('en cours\n');
});

test('pull : historiques divergents et arbre modifié sur un autre fichier, les trois changements gardés', async () => {
  commitFile(a, 'local.md', 'local\n');
  fs.writeFileSync(path.join(a, 'CLAUDE.md'), 'en cours\n');
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  await syncPull(a);
  expect(fs.readFileSync(path.join(a, 'local.md'), 'utf8')).toBe('local\n');
  expect(fs.readFileSync(path.join(a, 'distant.md'), 'utf8')).toBe('distant\n');
  expect(fs.readFileSync(path.join(a, 'CLAUDE.md'), 'utf8')).toBe('en cours\n');
  expect(git(a, 'rev-list', '--count', 'HEAD..origin/main')).toBe('0');
  await syncPush(a, 'agent-hub: x 1');
  git(b, 'pull', '-q');
  expect(fs.readFileSync(path.join(b, 'CLAUDE.md'), 'utf8')).toBe('en cours\n');
  expect(fs.readFileSync(path.join(b, 'local.md'), 'utf8')).toBe('local\n');
});

test('pull divergent : un secret dans les changements en attente bloque sans commit', async () => {
  const secret = 'sk-ant-oat01-secret-de-test';
  commitFile(a, 'local.md', 'local\n');
  fs.writeFileSync(path.join(a, 'memoire.md'), `note ${secret}\n`);
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  const before = commitCount(a);
  await expect(syncPull(a, undefined, [secret])).rejects.toThrow(
    new SyncError('Synchro de ~/.claude impossible : un secret a été détecté'),
  );
  expect(commitCount(a)).toBe(before);
  expect(git(a, 'diff', '--cached', '--name-only')).toBe('');
});

test('retirer un secret déjà commité n’est pas refusé : seules les lignes ajoutées comptent', async () => {
  const secret = 'sk-ant-oat01-secret-de-test';
  commitFile(a, 'memoire.md', `ligne 1\n${secret}\nligne 3\n`);
  git(a, 'push', '-q');
  fs.writeFileSync(path.join(a, 'memoire.md'), 'ligne 1\nligne 3\n');
  await syncPush(a, 'agent-hub: nettoyage', undefined, [secret]);
  expect(git(a, 'log', '-1', '--format=%s')).toBe('agent-hub: nettoyage');
});

test('diff --cached en échec : index vidé avant l’erreur', async () => {
  const real = createGit();
  const failingDiff = async (args: string[]) =>
    args.includes('diff') ? { code: 1, stdout: '', stderr: 'trop gros' } : real(args);
  fs.writeFileSync(path.join(a, 'memoire.md'), 'note\n');
  await expect(syncPush(a, 'agent-hub: x 1', failingDiff, ['sk-ant-oat01-secret-de-test'])).rejects.toBeInstanceOf(SyncError);
  expect(git(a, 'diff', '--cached', '--name-only')).toBe('');
});

test('clé privée ajoutée refusée même sans secret configuré', async () => {
  const before = commitCount(a);
  fs.writeFileSync(path.join(a, 'cle.txt'), '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n');
  await expect(syncPush(a, 'agent-hub: x 1')).rejects.toThrow(
    new SyncError('Synchro de ~/.claude impossible : un secret a été détecté'),
  );
  expect(commitCount(a)).toBe(before);
  expect(git(a, 'diff', '--cached', '--name-only')).toBe('');
});

test('secret dans un nom de fichier indexé refusé', async () => {
  const secret = 'sk-ant-oat01-secret-de-test';
  fs.writeFileSync(path.join(a, `${secret}.md`), 'rien\n');
  await expect(syncPush(a, 'agent-hub: x 1', undefined, [secret])).rejects.toThrow(
    new SyncError('Synchro de ~/.claude impossible : un secret a été détecté'),
  );
  expect(git(a, 'diff', '--cached', '--name-only')).toBe('');
});

test('diff demandé sans couleur, noms des fichiers lus avec -z', async () => {
  const calls: string[][] = [];
  const real = createGit();
  const spy = async (args: string[]) => {
    calls.push(args);
    return real(args);
  };
  fs.writeFileSync(path.join(a, 'memoire.md'), 'note\n');
  await syncPush(a, 'agent-hub: x 1', spy, ['sk-ant-oat01-secret-de-test']);
  const diffs = calls.filter((c) => c.includes('diff'));
  expect(diffs.every((c) => c.includes('--no-color'))).toBe(true);
  expect(diffs.some((c) => c.includes('--name-only') && c.includes('-z'))).toBe(true);
});

test('opérations git sérialisées : jamais deux commandes git en même temps', async () => {
  let actives = 0;
  let maximum = 0;
  const lente = async (args: string[]) => {
    actives++;
    maximum = Math.max(maximum, actives);
    await new Promise((r) => setTimeout(r, 5));
    actives--;
    return { code: 0, stdout: args.includes('status') ? ' M x\n' : '', stderr: '' };
  };
  await Promise.all([syncPull('/d', lente), syncPush('/d', 'm', lente), syncPull('/d', lente), syncPush('/d', 'm', lente)]);
  expect(maximum).toBe(1);
});

test('une opération en échec ne bloque pas la file', async () => {
  const echec = async () => ({ code: 1, stdout: '', stderr: '' });
  await expect(syncPull('/d', echec)).rejects.toBeInstanceOf(SyncError);
  const ok = async (args: string[]) => ({ code: 0, stdout: '', stderr: String(args.length) });
  await syncPull('/d', ok);
});
