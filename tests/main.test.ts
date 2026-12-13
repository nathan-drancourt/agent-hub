import { execFile, spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDb, type Database } from '../src/db.js';
import { start } from '../src/main.js';
import type { Spawner } from '../src/runner/runner.js';
import type { RunState } from '../src/runs/state.js';
import type { GitExec } from '../src/sync/claude-home.js';

const NOW = 1_765_440_000_000;
const FAKE_CLAUDE = path.resolve('scripts/fake-claude.mjs');
const RESTART_PROMPT = 'Le serveur a redémarré pendant ton tour. Reprends là où tu en étais.';

type Spawned = { args: string[]; stdin: string };
type Hub = Awaited<ReturnType<typeof start>>;

let dir: string;
let tmpDb: string;
let spawned: Spawned[];
let delays: number[];
let hub: Hub | null;

const okGit: GitExec = async () => ({ code: 0, stdout: '', stderr: '' });

/** Comme dans tests/runner : lance le faux claude et garde les arguments et l'entrée standard. */
const recordingSpawn: Spawner & { lastArgs?: string[] } = (_cmd, args, opts) => {
  const record: Spawned = { args, stdin: '' };
  spawned.push(record);
  recordingSpawn.lastArgs = args;
  const child = nodeSpawn(process.execPath, [FAKE_CLAUDE, ...args], { ...opts, shell: false }) as ChildProcessWithoutNullStreams;
  const end = child.stdin.end.bind(child.stdin);
  const write = child.stdin.write.bind(child.stdin);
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

type Seed = {
  id: string;
  agentId: string;
  state: RunState;
  sessionId?: string | null;
  pendingPrompt?: string | null;
  resumeAt?: number | null;
};

/** Écrit directement un lancement dans la base, comme l'aurait laissé un serveur arrêté brutalement. */
function insertRun(db: Database, s: Seed): void {
  db.prepare(
    `INSERT INTO runs (id, agent_id, state, input, session_id, pending_prompt, outcome_text, error, resume_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
  ).run(s.id, s.agentId, s.state, '{}', s.sessionId ?? null, s.pendingPrompt ?? 'SCENARIO=livrable', s.resumeAt ?? null, NOW, NOW);
}

function seed(...runs: Seed[]): void {
  const db = openDb(tmpDb);
  for (const r of runs) insertRun(db, r);
  db.close();
}

const startHub = async (): Promise<Hub> => {
  hub = await start(
    { HOST: '127.0.0.1', PORT: '0', DB_PATH: tmpDb, AGENTS_DIR: 'tests/fixtures/agents' },
    {
      spawn: recordingSpawn,
      git: okGit,
      now: () => NOW,
      setTimer: (_fn, ms) => {
        delays.push(ms);
        return null;
      },
    },
  );
  return hub;
};

const runState = async (h: Hub, id: string): Promise<RunState> => {
  const res = await h.app.inject({ method: 'GET', url: `/api/runs/${id}` });
  return (res.json() as { run: { state: RunState } }).run.state;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-main-'));
  tmpDb = path.join(dir, 'hub.db');
  spawned = [];
  delays = [];
  hub = null;
});

afterEach(async () => {
  if (hub) await hub.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('un lancement running au redémarrage reprend avec --resume', async () => {
  seed({ id: 'r1', agentId: 'fake', state: 'running', sessionId: 'fake-1' });
  const h = await startHub();
  await h.runner.idle();
  expect(recordingSpawn.lastArgs).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
  expect(spawned.at(-1)!.stdin).toBe(`${RESTART_PROMPT}\n\nPour rappel, mon dernier message : SCENARIO=livrable`);
  expect(await runState(h, 'r1')).toBe('delivered');
});

test('un lancement running sans session repart de zéro avec son prompt', async () => {
  seed({ id: 'r1', agentId: 'fake', state: 'running', sessionId: null, pendingPrompt: 'SCENARIO=livrable premier tour' });
  const h = await startHub();
  await h.runner.idle();
  expect(spawned).toHaveLength(1);
  expect(spawned[0].args).not.toContain('--resume');
  expect(spawned[0].stdin).toBe('SCENARIO=livrable premier tour');
  expect(await runState(h, 'r1')).toBe('delivered');
});

test('quota_paused : échéance passée relancée, échéance future réarmée', async () => {
  seed(
    { id: 'passe', agentId: 'fake', state: 'quota_paused', sessionId: 'fake-1', resumeAt: NOW - 1_000 },
    { id: 'futur', agentId: 'fake', state: 'quota_paused', sessionId: 'fake-1', resumeAt: NOW + 60_000 },
  );
  const h = await startHub();
  await h.runner.idle();
  expect(spawned).toHaveLength(1);
  expect(spawned[0].args).toEqual(expect.arrayContaining(['--resume', 'fake-1']));
  expect(await runState(h, 'passe')).toBe('delivered');
  expect(await runState(h, 'futur')).toBe('quota_paused');
  expect(delays).toContain(60_000);
});

test('stop() ferme le serveur', async () => {
  const h = await startHub();
  const { port } = h.app.server.address() as { port: number };
  const ok = await fetch(`http://127.0.0.1:${port}/api/agents`);
  expect(ok.status).toBe(200);
  await h.stop();
  hub = null;
  await expect(fetch(`http://127.0.0.1:${port}/api/agents`)).rejects.toThrow();
});

test('secrets de la configuration : jamais commités dans ~/.claude', async () => {
  const jeton = 'sk-ant-oat01-secret-de-test';
  const calls: string[][] = [];
  const git: GitExec = async (args) => {
    calls.push(args);
    const stdout = args.includes('status') ? ' M x\n' : args.includes('diff') ? `diff --git a/x b/x\n@@ -0,0 +1 @@\n+${jeton}\n` : '';
    return { code: 0, stdout, stderr: '' };
  };
  seed({ id: 'r1', agentId: 'fake', state: 'running' });
  hub = await start(
    { HOST: '127.0.0.1', PORT: '0', DB_PATH: tmpDb, AGENTS_DIR: 'tests/fixtures/agents', CLAUDE_CODE_OAUTH_TOKEN: jeton },
    { spawn: recordingSpawn, git, now: () => NOW, setTimer: () => null },
  );
  await hub.runner.idle();
  expect(calls.some((args) => args.includes('commit'))).toBe(false);
  const res = await hub.app.inject({ method: 'GET', url: '/api/runs/r1' });
  expect(res.body).toContain('un secret a été détecté');
  expect(res.body).not.toContain(jeton);
});

test('point d\'entrée reconnu quand le chemin passe par un lien', async () => {
  const lien = path.join(dir, 'src-lien');
  fs.symlinkSync(path.resolve('src'), lien, 'junction');
  const env = { ...process.env };
  delete env.HOST;
  const stderr = await new Promise<string>((resolve) => {
    execFile(process.execPath, ['--import', 'tsx', path.join(lien, 'main.ts')], { env }, (_err, _out, err) => resolve(String(err)));
  });
  fs.unlinkSync(lien);
  expect(stderr).toContain('Démarrage impossible');
}, 30_000);

test('garde d’origine : HOST, localhost, 127.0.0.1 et l’hôte de PUBLIC_URL seulement', async () => {
  hub = await start(
    { HOST: '127.0.0.1', PORT: '0', DB_PATH: tmpDb, AGENTS_DIR: 'tests/fixtures/agents', PUBLIC_URL: 'https://Hub.Example.ts.net/' },
    { spawn: recordingSpawn, git: okGit, now: () => NOW, setTimer: () => null },
  );
  const statut = async (host: string) =>
    (await hub!.app.inject({ method: 'GET', url: '/api/agents', headers: { host } })).statusCode;
  for (const host of ['127.0.0.1:8787', 'localhost', 'hub.example.ts.net']) expect(await statut(host)).toBe(200);
  expect(await statut('evil.test')).toBe(403);
});

test('WEB_DIR : l’interface construite est servie par le Hub', async () => {
  fs.writeFileSync(path.join(dir, 'index.html'), 'interface');
  hub = await start(
    { HOST: '127.0.0.1', PORT: '0', DB_PATH: tmpDb, AGENTS_DIR: 'tests/fixtures/agents', WEB_DIR: dir },
    { spawn: recordingSpawn, git: okGit, now: () => NOW, setTimer: () => null },
  );
  const res = await hub.app.inject({ url: '/', headers: { host: '127.0.0.1' } });
  expect(res.body).toBe('interface');
});
