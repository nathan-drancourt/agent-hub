import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import type { Run } from '../../src/runs/repo.js';
import { makeSyncHooks, SyncError, syncPull, syncPush } from '../../src/sync/claude-home.js';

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
  execFileSync('git', ['clone', '-q', bare, b], { stdio: 'ignore' });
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

test('divergence : SyncError', async () => {
  commitFile(a, 'local.md', 'local\n');
  commitFile(b, 'distant.md', 'distant\n');
  git(b, 'push', '-q');
  await expect(syncPull(a)).rejects.toBeInstanceOf(SyncError);
  await expect(syncPull(a)).rejects.toThrow('Synchro de ~/.claude impossible : conflit ou réseau');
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
  expect(calls).toEqual([['-C', '/home/agent/.claude', 'pull', '--ff-only']]);
  calls.length = 0;
  await hooks.afterRun(run, sheet);
  expect(calls).toContainEqual([
    '-C', '/home/agent/.claude',
    '-c', 'user.name=agent-hub', '-c', 'user.email=agent-hub@localhost',
    'commit', '-m', 'agent-hub: linkedin-post r7',
  ]);
  expect(calls.at(-1)).toEqual(['-C', '/home/agent/.claude', 'push']);
});
