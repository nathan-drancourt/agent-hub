import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import type { Config } from '../../src/config.js';
import { openDb } from '../../src/db.js';
import { buildServer } from '../../src/hub/server.js';
import { Runner } from '../../src/runner/runner.js';
import { RunRepo } from '../../src/runs/repo.js';
import { testSheets } from '../fiches.js';

let tmp: string;
let repo: RunRepo;
let sheets: Map<string, AgentSheet>;
let app: FastifyInstance;
let rafraichi: number;

const corps = {
  nom: 'Veille',
  couleur: '#3fb950',
  skills: ['lk-veille'],
  entrees: [{ libelle: 'Sujet', type: 'texte' }],
  livrable: 'texte',
};
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  app.inject({ method, url, payload: payload as object });

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-api-agents-'));
  fs.mkdirSync(path.join(tmp, 'claude', 'skills', 'lk-veille'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'claude', 'skills', 'lk-veille', 'SKILL.md'), '#');
  rafraichi = 0;
  const bus = new Bus();
  repo = new RunRepo(openDb(':memory:'), bus, () => 1);
  sheets = testSheets();
  const config = { workRoot: tmp, maxConcurrent: 1, claudeBin: 'claude', quotaRetryMinutes: 30 } as Config;
  // Minuteurs inertes et aucun `claude` : les lancements restent en file.
  const runner = new Runner({
    repo,
    sheets,
    config,
    spawn: () => {
      throw new Error('jamais lancé');
    },
    hooks: { beforeRun: () => new Promise<void>(() => {}), afterRun: async () => {} },
    now: () => 1,
    setTimer: () => 0,
  });
  app = buildServer({
    runner,
    repo,
    bus,
    sheets,
    filesDir: path.join(tmp, 'files'),
    perso: {
      dir: path.join(tmp, 'perso'),
      claudeHome: path.join(tmp, 'claude'),
      refresh: async () => {
        rafraichi += 1;
      },
    },
  });
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('la liste des skills est rafraîchie avant d’être donnée', async () => {
  expect((await call('GET', '/api/skills')).json()).toEqual(['lk-veille']);
  expect(rafraichi).toBe(1);
});

test('créer, modifier puis supprimer, sans redémarrer', async () => {
  const cree = await call('POST', '/api/agents', corps);
  expect(cree.statusCode).toBe(201);
  expect(cree.json().id).toBe('perso-veille');
  expect(cree.json().agents.at(-1)).toMatchObject({ id: 'perso-veille', nom: 'Veille', modifiable: true });
  expect((await call('GET', '/api/agents')).json().find((a: { id: string }) => a.id === 'fake').modifiable).toBe(false);

  const lance = await call('POST', '/api/runs', { agentId: 'perso-veille', input: { champ1: 'IA' } });
  expect(lance.statusCode).toBe(201);
  // Un lancement actif bloque la suppression.
  expect((await call('DELETE', '/api/agents/perso-veille')).statusCode).toBe(409);
  repo.apply(lance.json().id, 'cancel');

  const modifie = await call('PUT', '/api/agents/perso-veille', { ...corps, nom: 'Veille IA' });
  expect(modifie.statusCode).toBe(200);
  expect(sheets.get('perso-veille')?.nom).toBe('Veille IA');

  const supprime = await call('DELETE', '/api/agents/perso-veille');
  expect(supprime.statusCode).toBe(200);
  expect(sheets.has('perso-veille')).toBe(false);
});

test('les agents livrés avec le Hub ne se modifient ni ne se suppriment', async () => {
  expect((await call('PUT', '/api/agents/fake', corps)).statusCode).toBe(403);
  expect((await call('DELETE', '/api/agents/fake')).statusCode).toBe(403);
  expect((await call('DELETE', '/api/agents/perso-inconnu')).statusCode).toBe(404);
  expect(sheets.has('fake')).toBe(true);
});

test('aucun droit ne peut être demandé, et seuls les skills du Hub sont acceptés', async () => {
  for (const refuse of [
    { ...corps, permissions: { allow: ['Bash'], deny: [] } },
    { ...corps, scripts: ['/bin/sh'] },
    { ...corps, ecriture: '/' },
    { ...corps, skills: ['inconnu'] },
    { ...corps, couleur: 'red;x' },
    { ...corps, nom: '   ' },
    { ...corps, entrees: [] },
    { ...corps, entrees: [{ libelle: 'A\nB', type: 'texte' }] },
    { ...corps, livrable: 'deploiement' },
  ]) {
    expect((await call('POST', '/api/agents', refuse)).statusCode, JSON.stringify(refuse)).toBe(400);
  }
  expect(fs.existsSync(path.join(tmp, 'perso'))).toBe(false);
});
