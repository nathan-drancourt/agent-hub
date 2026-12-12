import { beforeEach, expect, test } from 'vitest';
import { Bus } from '../../src/bus.js';
import { openDb } from '../../src/db.js';
import { RunRepo, type Run } from '../../src/runs/repo.js';

let bus: Bus;
let repo: RunRepo;

beforeEach(() => {
  let t = 0;
  bus = new Bus();
  repo = new RunRepo(openDb(':memory:'), bus, () => ++t);
});

test('create puis apply start', () => {
  const r = repo.create('fake', { idee: 'x' }, 'prompt');
  expect(r.state).toBe('queued');
  expect(repo.apply(r.id, 'start').state).toBe('running');
});

test('transition illégale ne modifie rien', () => {
  const r = repo.create('fake', {}, 'p');
  expect(() => repo.apply(r.id, 'answer')).toThrow();
  expect(repo.get(r.id)!.state).toBe('queued');
});

test('événements ordonnés et publiés', () => {
  const seen: unknown[] = [];
  bus.on('event', (e) => seen.push(e));
  const r = repo.create('fake', {}, 'p');
  repo.appendEvent(r.id, { kind: 'text', payload: { text: 'a' } });
  repo.appendEvent(r.id, { kind: 'text', payload: { text: 'b' } });
  expect(repo.events(r.id).map((e) => e.payload.text)).toEqual(['a', 'b']);
  expect(repo.events(r.id, repo.events(r.id)[0].id)).toHaveLength(1);
  expect(seen).toHaveLength(2);
});

test('create enregistre le lancement complet et le publie', () => {
  const seen: Run[] = [];
  bus.on('run', (r: Run) => seen.push(r));
  const r = repo.create('fake', { idee: 'x' }, 'prompt');
  expect(r).toEqual({
    id: r.id,
    agentId: 'fake',
    state: 'queued',
    input: { idee: 'x' },
    sessionId: null,
    pendingPrompt: 'prompt',
    outcomeText: null,
    error: null,
    resumeAt: null,
    createdAt: 1,
    updatedAt: 1,
  });
  expect(repo.get(r.id)).toEqual(r);
  expect(seen).toEqual([r]);
});

test('get inconnu renvoie null, apply inconnu lève une erreur', () => {
  expect(repo.get('nope')).toBeNull();
  expect(() => repo.apply('nope', 'start')).toThrow('Lancement introuvable : nope');
});

test('apply applique le patch : undefined conservé, null effacé', () => {
  const r = repo.create('fake', {}, 'p');
  const seen: Run[] = [];
  bus.on('run', (x: Run) => seen.push(x));
  const a = repo.apply(r.id, 'start', { sessionId: 's1', pendingPrompt: null, resumeAt: undefined });
  expect(a).toMatchObject({ state: 'running', sessionId: 's1', pendingPrompt: null, resumeAt: null, updatedAt: 2 });
  const b = repo.apply(r.id, 'quota', { resumeAt: 99, sessionId: undefined });
  expect(b).toMatchObject({ state: 'quota_paused', sessionId: 's1', resumeAt: 99 });
  expect(repo.get(r.id)).toEqual(b);
  expect(seen).toEqual([a, b]);
});

test('transition illégale ne publie rien', () => {
  const r = repo.create('fake', {}, 'p');
  const seen: Run[] = [];
  bus.on('run', (x: Run) => seen.push(x));
  expect(() => repo.apply(r.id, 'validate', { error: 'x' })).toThrow();
  expect(seen).toHaveLength(0);
  expect(repo.get(r.id)!.error).toBeNull();
});

test('list du plus récent au plus ancien, filtrable par état', () => {
  const a = repo.create('fake', {}, 'p');
  const b = repo.create('fake', {}, 'p');
  const c = repo.create('fake', {}, 'p');
  repo.apply(b.id, 'start');
  expect(repo.list().map((r) => r.id)).toEqual([c.id, b.id, a.id]);
  expect(repo.list({ states: ['queued'] }).map((r) => r.id)).toEqual([c.id, a.id]);
  expect(repo.list({ states: ['running', 'queued'] })).toHaveLength(3);
  expect(repo.list({ states: [] })).toEqual([]);
});

test('événement publié avec son id et son horodatage', () => {
  const seen: unknown[] = [];
  bus.on('event', (e) => seen.push(e));
  const r = repo.create('fake', {}, 'p');
  const id = repo.appendEvent(r.id, { kind: 'tool', payload: { name: 'Read' } });
  expect(seen).toEqual([{ runId: r.id, id, ts: 2, kind: 'tool', payload: { name: 'Read' } }]);
  expect(repo.events(r.id)).toEqual([{ id, ts: 2, kind: 'tool', payload: { name: 'Read' } }]);
});

test('setSession écrit la session sans transition et publie le lancement', () => {
  const r = repo.create('fake', {}, 'p');
  repo.apply(r.id, 'start');
  const seen: Run[] = [];
  bus.on('run', (run: Run) => seen.push(run));
  repo.setSession(r.id, 's-9');
  expect(repo.get(r.id)).toMatchObject({ state: 'running', sessionId: 's-9' });
  expect(seen).toEqual([repo.get(r.id)]);
});
