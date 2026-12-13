import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import { testSheets } from '../fiches.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { RunRepo } from '../../src/runs/repo.js';
import { IllegalTransition } from '../../src/runs/state.js';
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
  sheets = testSheets();
  config = {
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    agentsDir: 'agents',
    persoDir: '.',
    discussionsDir: '.',
    workRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-work-')),
    claudeHome: os.tmpdir(),
    filesDir: path.join(os.tmpdir(), 'agent-hub-inutilise'),
    claudeBin: 'claude',
    webDir: null,
    maxConcurrent: 1,
    ntfyUrl: null,
    publicUrl: null,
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

/** Processus muet qui survit à SIGTERM : il ne se ferme que lorsque le test émet `close`. */
function sourd() {
  const signals: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: (signal: string) => signals.push(signal) > 0,
  });
  const delaysLocal: number[] = [];
  const pending: { fn: () => void; ms: number }[] = [];
  const r = new Runner({
    repo,
    sheets,
    config,
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    now: () => NOW,
    setTimer: (fn, ms) => {
      delaysLocal.push(ms);
      pending.push({ fn, ms });
      return pending.length;
    },
  });
  const fire = (ms: number) => {
    for (const t of pending.filter((p) => p.ms === ms)) t.fn();
  };
  const line = (obj: unknown) => new Promise<void>((resolve) => {
    child.stdout.write(`${JSON.stringify(obj)}\n`, () => setImmediate(resolve));
  });
  const close = async () => {
    child.emit('close', null);
    await r.idle();
  };
  return { r, child, signals, fire, line, close };
}

const TRENTE_MIN = 30 * 60_000;

test('annulation d’un processus sourd : SIGKILL 10 s après SIGTERM', async () => {
  const s = sourd();
  const r = s.r.enqueue('fake', { idee: 'x' }); await new Promise(setImmediate);
  s.r.cancel(r.id);
  expect(s.signals).toEqual(['SIGTERM']);
  s.fire(10_000);
  expect(s.signals).toEqual(['SIGTERM', 'SIGKILL']);
  await s.close();
});

test('délai dépassé sur un processus sourd : SIGKILL 10 s après SIGTERM', async () => {
  const s = sourd();
  s.r.enqueue('fake', { idee: 'x' }); await new Promise(setImmediate);
  s.fire(TRENTE_MIN);
  expect(s.signals).toEqual(['SIGTERM']);
  s.fire(10_000);
  expect(s.signals).toEqual(['SIGTERM', 'SIGKILL']);
  await s.close();
});

test('processus fermé après SIGTERM : pas de SIGKILL', async () => {
  const s = sourd();
  const r = s.r.enqueue('fake', { idee: 'x' }); await new Promise(setImmediate);
  s.r.cancel(r.id);
  await s.close();
  s.fire(10_000);
  expect(s.signals).toEqual(['SIGTERM']);
});

test('session enregistrée dès la ligne d’init, avant la fin du tour', async () => {
  const s = sourd();
  const r = s.r.enqueue('fake', { idee: 'x' }); await new Promise(setImmediate);
  await s.line({ type: 'system', subtype: 'init', session_id: 'tot-1' });
  expect(repo.get(r.id)).toMatchObject({ state: 'running', sessionId: 'tot-1' });
  s.fire(TRENTE_MIN);
  expect(repo.get(r.id)).toMatchObject({ state: 'error', sessionId: 'tot-1' });
  await s.close();
});

test('claude ne reçoit qu’une liste blanche de variables d’environnement', async () => {
  const ajoutees = {
    ANTHROPIC_API_KEY: 'sk-test', NTFY_URL: 'https://ntfy.sh/x', HOST: '100.0.0.1',
    CLAUDE_CODE_OAUTH_TOKEN: 'jeton', GIT_TERMINAL_PROMPT: '0', TZ: 'Europe/Paris',
  };
  const avant = Object.fromEntries(Object.keys(ajoutees).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ajoutees);
  try {
    runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  } finally {
    for (const [k, v] of Object.entries(avant)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  // AGENT_HUB_SKILLS est posée par le Runner d'après la fiche, jamais héritée.
  const permises = ['HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'CLAUDE_CODE_OAUTH_TOKEN', 'GIT_TERMINAL_PROMPT', 'AGENT_HUB_SKILLS'];
  if (process.platform === 'win32') {
    permises.push('SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT', 'ComSpec');
  }
  expect(Object.keys(lastEnv()).filter((k) => !permises.includes(k))).toEqual([]);
  expect(lastEnv()).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: 'jeton', GIT_TERMINAL_PROMPT: '0', TZ: 'Europe/Paris' });
  expect(lastEnv().PATH).toBe(process.env.PATH);
});

test('après stop(), tick ne lance plus rien', async () => {
  runner.stop();
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' });
  runner.tick(); await settle();
  expect(spawnCount()).toBe(0);
  expect(repo.get(r.id)!.state).toBe('queued');
});

test('fiche avec ecriture : dossier créé, variables du hook transmises, --settings présent', async () => {
  const ecriture = path.join(config.workRoot, 'claude', 'agentdata');
  const scripts = [path.join(config.workRoot, 'a.mjs')];
  sheets.set('ecrit', { ...sheets.get('fake')!, id: 'ecrit', ecriture, scripts });
  runner.enqueue('ecrit', { idee: 'SCENARIO=livrable' }); await runner.idle();
  expect(fs.statSync(ecriture).isDirectory()).toBe(true);
  expect(lastEnv()).toMatchObject({ AGENT_HUB_WRITE_DIR: ecriture, AGENT_HUB_SCRIPTS: JSON.stringify(scripts) });
  expect(lastArgs()).toContain('--settings');
  expect(lastArgs()).toEqual(expect.arrayContaining(['--permission-mode', 'default']));
});

test('variables du hook jamais héritées du processus du Hub', async () => {
  process.env.AGENT_HUB_WRITE_DIR = '/';
  process.env.AGENT_HUB_SCRIPTS = '["/bin/sh"]';
  process.env.AGENT_HUB_SKILLS = '["gh-depot"]';
  try {
    runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  } finally {
    delete process.env.AGENT_HUB_WRITE_DIR;
    delete process.env.AGENT_HUB_SCRIPTS;
    delete process.env.AGENT_HUB_SKILLS;
  }
  expect(lastEnv().AGENT_HUB_WRITE_DIR).toBeUndefined();
  expect(lastEnv().AGENT_HUB_SCRIPTS).toBeUndefined();
  expect(lastEnv().AGENT_HUB_SKILLS).toBe('[]');
  expect(lastArgs()).toContain('--settings');
});

const RETRY = 'La tentative précédente a échoué. Reprends là où tu en étais.';

/** Lancement amené en erreur sans processus : le Runner arrêté ne le relance pas tout seul. */
const enErreur = (sessionId?: string) => {
  runner.stop();
  const id = repo.create('fake', {}, 'plus court').id;
  repo.apply(id, 'start');
  return repo.apply(id, 'fail', { sessionId, error: 'boum' });
};

test('retry depuis error : requeue et reprise de la session', () => {
  const r = enErreur('fake-1');
  expect(runner.retry(r.id)).toMatchObject({
    state: 'queued',
    sessionId: 'fake-1',
    pendingPrompt: `${RETRY}\n\nPour rappel, mon dernier message : plus court`,
  });
});

test('retry répété : le rappel ne s’empile pas', () => {
  const r = enErreur('fake-1');
  const premier = runner.retry(r.id).pendingPrompt;
  repo.apply(r.id, 'start');
  repo.apply(r.id, 'fail');
  expect(runner.retry(r.id).pendingPrompt).toBe(premier);
});

test('retry depuis error sans session : même prompt qu’avant', () => {
  const r = enErreur();
  expect(runner.retry(r.id)).toMatchObject({ state: 'queued', pendingPrompt: 'plus court' });
});

test('retry relance claude avec la session', async () => {
  const r = runner.enqueue('fake', { idee: 'SCENARIO=livrable' }); await runner.idle();
  repo.apply(r.id, 'retouch', { pendingPrompt: 'SCENARIO=crash' });
  repo.apply(r.id, 'start');
  repo.apply(r.id, 'fail', { error: 'boum' });
  runner.retry(r.id); await runner.idle();
  expect(lastArgs()).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
  expect(lastSpawn().stdin).toContain(RETRY);
});

test('retry depuis quota_paused : requeue avec le même prompt', () => {
  runner.stop();
  const id = repo.create('fake', {}, 'plus court').id;
  repo.apply(id, 'start');
  repo.apply(id, 'quota', { sessionId: 'fake-1', resumeAt: NOW + 1000 });
  expect(runner.retry(id)).toMatchObject({ state: 'queued', pendingPrompt: 'plus court' });
});

test('retry depuis running ou delivered : IllegalTransition, rien ne change', () => {
  runner.stop();
  const id = repo.create('fake', {}, 'x').id;
  for (const ev of ['start', 'deliver'] as const) {
    const avant = repo.apply(id, ev, { sessionId: 'fake-1' });
    expect(() => runner.retry(id)).toThrow(IllegalTransition);
    expect(repo.get(id)).toEqual(avant);
  }
});

test('minuteur de quota périmé : ne raccourcit pas une nouvelle pause', () => {
  const id = repo.create('fake', {}, 'x').id;
  repo.apply(id, 'start');
  const ancienne = repo.apply(id, 'quota', { resumeAt: NOW + 60_000 });
  runner.stop(); fireTimers();
  runner.scheduleQuotaResume(ancienne);
  // Relance manuelle, puis nouvelle pause avec une échéance plus lointaine.
  runner.retry(id);
  repo.apply(id, 'start');
  repo.apply(id, 'quota', { resumeAt: NOW + 120_000 });
  fireTimers();
  expect(repo.get(id)!.state).toBe('quota_paused');
});
