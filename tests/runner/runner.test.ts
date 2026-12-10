import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { loadSheets, type AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { RunRepo } from '../../src/runs/repo.js';
import { Runner, type Hooks, type Spawner } from '../../src/runner/runner.js';

const NOW = 1_765_440_000_000;
const FAKE_CLAUDE = path.resolve('scripts/fake-claude.mjs');

type Spawned = { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; stdin: string };

let repo: RunRepo;
let runner: Runner;
let hooks: Hooks;
let sheets: Map<string, AgentSheet>;
let config: Config;
let timers: (() => void)[];
let delays: number[];
let spawned: Spawned[];

const fireTimers = () => {
  const pending = timers;
  timers = [];
  for (const fn of pending) fn();
};
const lastSpawn = () => spawned.at(-1)!;
const lastArgs = () => lastSpawn().args;
const lastEnv = () => lastSpawn().env;
const spawnCount = () => spawned.length;
const settle = async () => {
  await runner.idle();
  await new Promise(setImmediate);
};

const spawn: Spawner = (cmd, args, opts) => {
  const record: Spawned = { cmd, args, cwd: opts.cwd, env: opts.env, stdin: '' };
  spawned.push(record);
  const child = nodeSpawn(process.execPath, [FAKE_CLAUDE, ...args], { ...opts, shell: false }) as ChildProcessWithoutNullStreams;
  const write = child.stdin.write.bind(child.stdin);
  const end = child.stdin.end.bind(child.stdin);
  child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string') record.stdin += chunk;
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof child.stdin.write;
  child.stdin.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (typeof chunk === 'string') record.stdin += chunk;
    return (end as (...a: unknown[]) => typeof child.stdin)(chunk, ...rest);
  }) as typeof child.stdin.end;
  return child;
};

beforeEach(() => {
  timers = [];
  delays = [];
  spawned = [];
  repo = new RunRepo(openDb(':memory:'), new Bus(), () => NOW);
  sheets = loadSheets('agents');
  config = {
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    agentsDir: 'agents',
    workRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-work-')),
    claudeHome: os.tmpdir(),
    claudeBin: 'claude',
    maxConcurrent: 1,
    ntfyUrl: null,
    quotaRetryMinutes: 30,
  };
  hooks = { beforeRun: async () => {}, afterRun: async () => {} };
  runner = new Runner({
    repo,
    sheets,
    config,
    spawn,
    hooks,
    now: () => NOW,
    setTimer: (fn, ms) => {
      timers.push(fn);
      delays.push(ms);
      return timers.length;
    },
  });
});

afterEach(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  for (const r of repo.list({ states: ['running', 'queued'] })) runner.cancel(r.id);
  await settle();
  fs.rmSync(config.workRoot, { recursive: true, force: true });
});

test('question puis réponse puis livrable', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=question' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'waiting_user', outcomeText: expect.any(String), sessionId: 'fake-1' });
  runner.answer(r.id, 'SCENARIO=livrable'); await runner.idle();
  expect(repo.get(r.id)!.state).toBe('delivered');
  expect(lastArgs()).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
});

test('quota : pause puis reprise automatique', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=quota' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'quota_paused', resumeAt: NOW + 30 * 60_000 });
  fireTimers(); expect(repo.get(r.id)!.state).not.toBe('quota_paused');
});

test('crash : erreur avec journal', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=crash' }); await runner.idle();
  expect(repo.get(r.id)!.state).toBe('error'); expect(repo.events(r.id).length).toBeGreaterThan(0);
});

test('concurrence limitée à maxConcurrent', async () => {
  runner.enqueue('fake', { idee: 'SCENARIO=lent' }); runner.enqueue('fake', { idee: 'SCENARIO=lent' });
  await new Promise(setImmediate);
  expect(repo.list({ states: ['running'] })).toHaveLength(1);
  expect(repo.list({ states: ['queued'] })).toHaveLength(1);
});

test('délai dépassé', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=lent' }); await new Promise(setImmediate);
  fireTimers(); await settle();                    // le minuteur de délai de 30 min se déclenche
  expect(repo.get(r.id)).toMatchObject({ state: 'error', error: 'Délai dépassé (30 min)' });
});

test('ANTHROPIC_API_KEY retirée de l\'environnement', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test'; runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(lastEnv().ANTHROPIC_API_KEY).toBeUndefined();
});

test('beforeRun en échec : pas de lancement de claude', async () => {
  hooks.beforeRun = async () => { throw new Error('Conflit de synchro'); };
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'error', error: 'Conflit de synchro' }); expect(spawnCount()).toBe(0);
});

test('le prompt passe par stdin, jamais par les arguments', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(repo.get(r.id)).toMatchObject({ state: 'delivered', outcomeText: 'Post final' });
  expect(lastSpawn().cmd).toBe('claude');
  expect(lastSpawn().stdin).toBe(repo.get(r.id)!.pendingPrompt);
  expect(lastSpawn().stdin).toContain('SCENARIO=livrable');
  expect(lastArgs().some((a) => a.includes('SCENARIO'))).toBe(false);
});

test('agent inconnu refusé', () => {
  expect(() => runner.enqueue('inconnu', {})).toThrow('Agent inconnu : inconnu');
});

test('déploiement : dossier de travail propre au lancement', async () => {
  sheets.set('deploy', { ...sheets.get('fake')!, id: 'deploy', livrable: 'deploiement' });
  const r = runner.enqueue('deploy', { idee: 'SCENARIO=livrable' }); await runner.idle();
  const attendu = path.join(config.workRoot, 'deploy', r.id);
  expect(lastSpawn().cwd).toBe(attendu);
  expect(fs.existsSync(attendu)).toBe(true);
});

test('annulation : processus tué, état cancelled définitif', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=lent' }); await new Promise(setImmediate);
  expect(repo.get(r.id)!.state).toBe('running');
  expect(runner.cancel(r.id).state).toBe('cancelled');
  await settle();
  expect(repo.get(r.id)!.state).toBe('cancelled');
});

test('afterRun en échec : journalisé sans changer l\'état', async () => {
  hooks.afterRun = async () => { throw new Error('Push refusé'); };
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(repo.get(r.id)!.state).toBe('delivered');
  expect(repo.events(r.id)).toContainEqual(expect.objectContaining({ kind: 'system', payload: { afterRunError: 'Push refusé' } }));
});

test('stderr journalisé ligne à ligne', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=crash' }); await runner.idle();
  expect(repo.events(r.id)).toContainEqual(expect.objectContaining({ kind: 'stderr', payload: { line: 'fake-claude : plantage simulé' } }));
});

test('file périmée : un lancement n\'est jamais exécuté deux fois', async () => {
  config.maxConcurrent = 2;
  const fantome = repo.create('fantome', {}, 'x');
  const r = repo.create('fake', { idee: 'SCENARIO=livrable' }, 'Ton idée : SCENARIO=livrable');
  runner.tick(); await settle();
  expect(spawnCount()).toBe(1);
  expect(repo.get(r.id)!.state).toBe('delivered');
  expect(repo.get(fantome.id)).toMatchObject({ state: 'error', error: 'Agent inconnu : fantome' });
});

test('afterRun appelé une fois après un délai dépassé', async () => {
  let appels = 0;
  hooks.afterRun = async () => { appels++; };
  const r = runner.enqueue('fake', { idee: 'SCENARIO=lent' }); await new Promise(setImmediate);
  fireTimers(); await settle();
  expect(repo.get(r.id)!.state).toBe('error');
  expect(appels).toBe(1);
});

test('afterRun appelé une fois après une annulation', async () => {
  let appels = 0;
  hooks.afterRun = async () => { appels++; };
  const r = runner.enqueue('fake', { idee: 'SCENARIO=lent' }); await new Promise(setImmediate);
  runner.cancel(r.id); await settle();
  expect(repo.get(r.id)!.state).toBe('cancelled');
  expect(appels).toBe(1);
});

test('stop : plus aucun tick périodique programmé', () => {
  expect(timers).toHaveLength(1);
  runner.stop(); fireTimers();
  expect(timers).toHaveLength(0);
});

test('scheduleQuotaResume : reprise à resumeAt, seulement si encore en pause', () => {
  const pause = (resumeAt: number) => {
    const id = repo.create('fake', {}, 'SCENARIO=livrable').id;
    repo.apply(id, 'start');
    return repo.apply(id, 'quota', { resumeAt });
  };
  const a = pause(NOW + 5 * 60_000);
  const b = pause(NOW - 60_000);
  runner.stop(); fireTimers();
  runner.scheduleQuotaResume(a); runner.scheduleQuotaResume(b);
  expect(delays.slice(-2)).toEqual([5 * 60_000, 0]);
  runner.cancel(b.id);
  fireTimers();
  expect(repo.get(a.id)!.state).not.toBe('quota_paused');
  expect(repo.get(b.id)!.state).toBe('cancelled');
});
