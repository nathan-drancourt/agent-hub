import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { loadSheets, parseSheet, type AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { buildServer } from '../../src/hub/server.js';
import { Runner, type Spawner } from '../../src/runner/runner.js';
import { RunRepo, type Run } from '../../src/runs/repo.js';

const NOW = 1_765_440_000_000;
const FAKE_CLAUDE = path.resolve('scripts/fake-claude.mjs');

let bus: Bus;
let repo: RunRepo;
let runner: Runner;
let sheets: Map<string, AgentSheet>;
let config: Config;
let app: FastifyInstance;

const spawn: Spawner = (_cmd, args, opts) =>
  nodeSpawn(process.execPath, [FAKE_CLAUDE, ...args], { ...opts, shell: false }) as ChildProcessWithoutNullStreams;

const post = (url: string, payload?: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const get = (url: string) => app.inject({ method: 'GET', url });
const enqueue = async (idee: string): Promise<Run> =>
  (await post('/api/runs', { agentId: 'fake', input: { idee } })).json() as Run;

beforeEach(() => {
  bus = new Bus();
  repo = new RunRepo(openDb(':memory:'), bus, () => NOW);
  sheets = loadSheets('agents');
  sheets.set(
    'choix',
    parseSheet(
      'choix',
      [
        'nom: Agent à choix',
        'couleur: "#000000"',
        'skills: []',
        'dossier: .',
        'entrees:',
        '  - { cle: ton, libelle: "Ton", type: choix, options: [sobre, enjoue] }',
        'livrable: texte',
        'permissions:',
        '  allow: [Read]',
      ].join('\n'),
    ),
  );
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
  // Les minuteurs (tick périodique, délai) ne se déclenchent jamais : les tests restent rapides et déterministes.
  runner = new Runner({ repo, sheets, config, spawn, now: () => NOW, setTimer: () => 0 });
  app = buildServer({ runner, repo, bus, sheets });
});

afterEach(async () => {
  for (const r of repo.list({ states: ['running', 'queued'] })) runner.cancel(r.id);
  await runner.idle();
  runner.stop();
  await app.close();
  fs.rmSync(config.workRoot, { recursive: true, force: true });
});

test('liste des agents', async () => {
  const res = await get('/api/agents');
  expect(res.statusCode).toBe(200);
  expect((res.json() as AgentSheet[]).map((s) => s.id)).toEqual(expect.arrayContaining(['fake', 'cv-audit', 'choix']));
});

test('création d\'un lancement : 201 et exécution', async () => {
  const res = await post('/api/runs', { agentId: 'fake', input: { idee: 'SCENARIO=livrable' } });
  expect(res.statusCode).toBe(201);
  const run = res.json() as Run;
  expect(run).toMatchObject({ agentId: 'fake', state: 'queued', input: { idee: 'SCENARIO=livrable' } });
  await runner.idle();
  expect(repo.get(run.id)!.state).toBe('delivered');
});

test('agent inconnu : 404', async () => {
  const res = await post('/api/runs', { agentId: 'inexistant', input: {} });
  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ erreur: 'Agent inconnu : inexistant' });
});

test('corps invalide ou JSON cassé : 400 sans message de zod', async () => {
  const sansInput = await post('/api/runs', { agentId: 'fake' });
  expect(sansInput.statusCode).toBe(400);
  expect(sansInput.json()).toEqual({ erreur: 'Requête invalide' });
  const casse = await app.inject({
    method: 'POST',
    url: '/api/runs',
    headers: { 'content-type': 'application/json' },
    payload: '{ pas du json',
  });
  expect(casse.statusCode).toBe(400);
  expect(casse.json()).toEqual({ erreur: 'Requête invalide' });
});

test('entrées invalides : 400 avec la clé fautive', async () => {
  const cases: [string, Record<string, string>, string][] = [
    ['fake', { idee: 'x', intrus: 'y' }, 'intrus'],
    ['fake', {}, 'idee'],
    ['fake', { idee: '   ' }, 'idee'],
    ['choix', { ton: 'agressif' }, 'ton'],
  ];
  for (const [agentId, input, cle] of cases) {
    const res = await post('/api/runs', { agentId, input });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ erreur: `Entrée invalide : ${cle}` });
  }
  expect(repo.list()).toHaveLength(0);
  expect((await post('/api/runs', { agentId: 'choix', input: { ton: 'sobre' } })).statusCode).toBe(201);
});

test('liste filtrée par état, récents d\'abord', async () => {
  const a = await enqueue('SCENARIO=livrable');
  await runner.idle();
  const b = await enqueue('SCENARIO=question');
  await runner.idle();
  expect((await get('/api/runs')).json().map((r: Run) => r.id)).toEqual([b.id, a.id]);
  expect((await get('/api/runs?state=waiting_user')).json().map((r: Run) => r.id)).toEqual([b.id]);
  expect((await get('/api/runs?state=delivered,waiting_user')).json()).toHaveLength(2);
  const inconnu = await get('/api/runs?state=delivered,perdu');
  expect(inconnu.statusCode).toBe(400);
  expect(inconnu.json()).toEqual({ erreur: 'État inconnu : perdu' });
});

test('events après N', async () => {
  const run = await enqueue('SCENARIO=livrable');
  await runner.idle();
  const all = (await get(`/api/runs/${run.id}`)).json() as { run: Run; events: { id: number }[] };
  expect(all.run.state).toBe('delivered');
  expect(all.events.length).toBeGreaterThan(1);
  const first = all.events[0]!.id;
  const after = (await get(`/api/runs/${run.id}?after=${first}`)).json() as { events: { id: number }[] };
  expect(after.events.map((e) => e.id)).toEqual(all.events.slice(1).map((e) => e.id));
  expect((await get(`/api/runs/${run.id}?after=-1`)).statusCode).toBe(400);
  expect((await get(`/api/runs/${run.id}?after=abc`)).statusCode).toBe(400);
});

test('lancement introuvable : 404 sur toutes les routes', async () => {
  const id = 'inexistant';
  for (const res of [
    await get(`/api/runs/${id}`),
    await post(`/api/runs/${id}/answer`, { text: 'oui' }),
    await post(`/api/runs/${id}/retouch`, { text: 'oui' }),
    await post(`/api/runs/${id}/cancel`),
  ]) {
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ erreur: 'Lancement introuvable' });
  }
});

test('réponse à une question : 200 et relance', async () => {
  const run = await enqueue('SCENARIO=question');
  await runner.idle();
  const res = await post(`/api/runs/${run.id}/answer`, { text: 'SCENARIO=livrable' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ id: run.id, state: 'queued' });
  await runner.idle();
  expect(repo.get(run.id)!.state).toBe('delivered');
});

test('réponse à un lancement qui n\'attend rien : 409 et état inchangé', async () => {
  const run = await enqueue('SCENARIO=livrable');
  await runner.idle();
  const res = await post(`/api/runs/${run.id}/answer`, { text: 'oui' });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toEqual({ erreur: "Ce lancement n'attend pas cette action (état : delivered)" });
  expect(repo.get(run.id)!.state).toBe('delivered');
});

test('texte vide : 400', async () => {
  const run = await enqueue('SCENARIO=question');
  await runner.idle();
  for (const text of ['', '   ']) {
    const res = await post(`/api/runs/${run.id}/answer`, { text });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ erreur: 'Le texte est vide' });
  }
  expect(repo.get(run.id)!.state).toBe('waiting_user');
});

test('retouche : 200 si livré, 409 sinon', async () => {
  const run = await enqueue('SCENARIO=question');
  await runner.idle();
  expect((await post(`/api/runs/${run.id}/retouch`, { text: 'plus court' })).statusCode).toBe(409);
  await post(`/api/runs/${run.id}/answer`, { text: 'SCENARIO=livrable' });
  await runner.idle();
  const res = await post(`/api/runs/${run.id}/retouch`, { text: 'SCENARIO=livrable plus court' });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ id: run.id, state: 'queued' });
  await runner.idle();
});

test('annulation : 200 puis 409 une fois terminal', async () => {
  const run = await enqueue('SCENARIO=lent');
  await new Promise(setImmediate);
  const res = await post(`/api/runs/${run.id}/cancel`);
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ id: run.id, state: 'cancelled' });
  await runner.idle();
  const again = await post(`/api/runs/${run.id}/cancel`);
  expect(again.statusCode).toBe(409);
  expect(again.json()).toEqual({ erreur: "Ce lancement n'attend pas cette action (état : cancelled)" });
});

test('le WebSocket relaie run et event', async () => {
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as { port: number };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: { type: string; [k: string]: unknown }[] = [];
  ws.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  const run = await enqueue('SCENARIO=livrable');
  await runner.idle();
  // Laisse les derniers messages traverser la boucle locale.
  await new Promise((r) => setTimeout(r, 50));
  ws.close();

  const runStates = messages.filter((m) => m.type === 'run').map((m) => (m.run as Run).state);
  // Deux fois « running » : au démarrage puis à l'enregistrement de la session.
  expect(runStates).toEqual(['queued', 'running', 'running', 'delivered']);
  const events = messages.filter((m) => m.type === 'event');
  expect(events.length).toBeGreaterThan(0);
  expect(events[0]).toEqual({
    type: 'event',
    runId: run.id,
    event: { id: expect.any(Number), ts: NOW, kind: expect.any(String), payload: expect.any(Object) },
  });
});

test('erreurs du routeur en français : URL mal encodée 400, identifiant trop long 414', async () => {
  const cases: [string, number][] = [
    ['/api/runs/%E0', 400],
    [`/api/runs/${'x'.repeat(101)}`, 414],
  ];
  for (const [url, status] of cases) {
    const res = await get(url);
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ erreur: 'Requête invalide' });
  }
});

test('type de contenu non pris en charge : 415 en français', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/runs',
    headers: { 'content-type': 'application/xml' },
    payload: '<run agentId="fake"/>',
  });
  expect(res.statusCode).toBe(415);
  expect(res.json()).toEqual({ erreur: 'Type de contenu non pris en charge' });
});

test('erreur interne : 500 en français et journalisée', async () => {
  const panne = new Error('base indisponible');
  const brokenRepo = Object.create(repo) as RunRepo;
  brokenRepo.list = () => {
    throw panne;
  };
  const log = vi.fn();
  const broken = buildServer({ runner, repo: brokenRepo, bus, sheets, log });
  try {
    const res = await broken.inject({ method: 'GET', url: '/api/runs' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ erreur: 'Erreur interne du serveur' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.any(String), panne);
  } finally {
    await broken.close();
  }
});
