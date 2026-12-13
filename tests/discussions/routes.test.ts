import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { projectSlug } from '../../src/discussions/store.js';
import { buildServer } from '../../src/hub/server.js';
import { Runner, type Spawner } from '../../src/runner/runner.js';
import { RunRepo } from '../../src/runs/repo.js';

const SESSION = '5e20fc20-4c06-41f5-91c0-0623ecdd1422';
const FAKE = path.resolve('scripts/fake-claude.mjs');
const transcript = [
  JSON.stringify({ type: 'user', message: { content: 'Refais mon CV' } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Voici ta nouvelle version' }] } }),
].join('\n');

let tmp: string;
let repo: RunRepo;
let runner: Runner;
let sheets: Map<string, AgentSheet>;
let app: FastifyInstance;
let lancements: string[][];
let horloge: number;

const spawn: Spawner = (_cmd, args, opts) => {
  lancements.push(args);
  return nodeSpawn(process.execPath, [FAKE, ...args], { ...opts, shell: false }) as ChildProcessWithoutNullStreams;
};

const json = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object });
const octets = (url: string, data: string) =>
  app.inject({ method: 'PUT', url, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from(data) });

const ouvrir = (extra: object = {}) => json('PUT', '/api/discussions/cv', { titre: 'CV audit', ...extra });
const terminer = () => octets(`/api/discussions/cv/transcript?session=${SESSION}`, transcript);
const importer = async () => {
  expect((await ouvrir()).statusCode).toBe(200);
  expect((await octets('/api/discussions/cv/files?path=notes%2Fcv.md', '# CV')).statusCode).toBe(200);
  return terminer();
};

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-disc-'));
  fs.mkdirSync(path.join(tmp, 'claude', 'skills', 'cv-audit'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'claude', 'skills', 'cv-audit', 'SKILL.md'), '#');
  lancements = [];
  horloge = 1000;
  const bus = new Bus();
  repo = new RunRepo(openDb(':memory:'), bus, () => horloge++);
  sheets = new Map();
  const config = { workRoot: tmp, maxConcurrent: 1, claudeBin: 'claude', quotaRetryMinutes: 30 } as Config;
  runner = new Runner({ repo, sheets, config, spawn, now: () => horloge, setTimer: () => 0 });
  app = buildServer({
    runner,
    repo,
    bus,
    sheets,
    filesDir: path.join(tmp, 'files'),
    discussions: { dir: path.join(tmp, 'discussions'), claudeHome: path.join(tmp, 'claude') },
  });
});
afterEach(async () => {
  await runner.idle();
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('une discussion envoyée apparaît avec son historique, sa session et ses fichiers', async () => {
  const res = await importer();
  expect(res.statusCode).toBe(201);
  const travail = path.join(tmp, 'discussions', 'disc-cv');
  expect(fs.readFileSync(path.join(travail, 'notes', 'cv.md'), 'utf8')).toBe('# CV');
  expect(fs.existsSync(path.join(tmp, 'claude', 'projects', projectSlug(travail), `${SESSION}.jsonl`))).toBe(true);

  const [agent] = (await json('GET', '/api/agents')).json();
  expect(agent).toMatchObject({ id: 'disc-cv', nom: 'CV audit', conversation: true, modifiable: false, skills: ['cv-audit'] });
  const run = repo.get(res.json().runId)!;
  expect(run).toMatchObject({ state: 'delivered', sessionId: SESSION, outcomeText: 'Voici ta nouvelle version' });
  expect(repo.events(run.id).map((e) => [e.kind, e.payload.text])).toEqual([
    ['user', 'Refais mon CV'],
    ['text', 'Voici ta nouvelle version'],
  ]);
});

test('répondre reprend la session dans le dossier importé, sans les réglages de ce dossier', async () => {
  const { runId } = (await importer()).json();
  expect((await json('POST', `/api/runs/${runId}/retouch`, { text: 'Plus court' })).statusCode).toBe(200);
  await runner.idle();
  const args = lancements[0]!;
  expect(args[args.indexOf('--resume') + 1]).toBe(SESSION);
  expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
  expect(args[args.indexOf('--append-system-prompt') + 1]).not.toContain('<<LIVRABLE>>');
  expect(repo.events(runId).find((e) => e.payload.hub === true)).toMatchObject({ kind: 'user', payload: { text: 'Plus court' } });
  expect(repo.get(runId)!.state).toBe('delivered');
});

test('une discussion ne se valide pas, et l’arrêter la laisse ouverte', async () => {
  const { runId } = (await importer()).json();
  expect((await json('POST', `/api/runs/${runId}/validate`)).statusCode).toBe(409);
  expect((await json('POST', `/api/runs/${runId}/reject`)).statusCode).toBe(409);
  await json('POST', `/api/runs/${runId}/retouch`, { text: 'SCENARIO=lent' });
  expect((await json('POST', `/api/runs/${runId}/cancel`)).json().state).toBe('delivered');
});

test('un renvoi n’écrase une discussion à laquelle on a répondu que si on le demande', async () => {
  const premier = (await importer()).json();
  expect((await importer()).statusCode).toBe(201);
  expect(repo.list()).toHaveLength(1);
  expect(repo.get(premier.runId)).toBeNull();

  const run = repo.list()[0]!;
  await json('POST', `/api/runs/${run.id}/retouch`, { text: 'Merci' });
  await runner.idle();
  expect((await ouvrir()).statusCode).toBe(409);
  expect((await ouvrir({ ecraser: true })).statusCode).toBe(200);
  expect((await terminer()).statusCode).toBe(201);
  expect(repo.list()).toHaveLength(1);
});

test('supprimer retire la discussion, ses fichiers et sa session', async () => {
  await importer();
  expect((await json('DELETE', '/api/discussions/disc-cv')).statusCode).toBe(200);
  const travail = path.join(tmp, 'discussions', 'disc-cv');
  expect(fs.existsSync(travail)).toBe(false);
  expect(fs.existsSync(`${travail}.yaml`)).toBe(false);
  expect(fs.existsSync(path.join(tmp, 'claude', 'projects', projectSlug(travail)))).toBe(false);
  expect(sheets.size).toBe(0);
  expect(repo.list()).toEqual([]);
});

test('rien ne s’écrit hors de la discussion ouverte', async () => {
  expect((await octets('/api/discussions/cv/files?path=a.md', 'x')).statusCode).toBe(409);
  expect((await terminer()).statusCode).toBe(409);
  await ouvrir();
  for (const chemin of ['..%2Fevade.md', '.claude%2Fsettings.json', '.mcp.json', '%2Ftmp%2Fx']) {
    expect((await octets(`/api/discussions/cv/files?path=${chemin}`, 'x')).statusCode, chemin).toBe(400);
  }
  expect((await octets('/api/discussions/cv/transcript?session=..%2Fx', transcript)).statusCode).toBe(400);
  expect((await json('PUT', '/api/discussions/..%2Fx', { titre: 'x' })).statusCode).toBe(400);
  expect(fs.existsSync(path.join(tmp, 'discussions', 'evade.md'))).toBe(false);
});
