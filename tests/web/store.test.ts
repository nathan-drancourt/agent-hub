import { expect, test } from 'vitest';
import { ApiError } from '../../web/src/api.js';
import { initialState, reduce, resync, type Action, type State } from '../../web/src/store.js';
import { agent, ev, run } from './fabriques.js';

const after = (...actions: Action[]): State => actions.reduce(reduce, initialState);

test('un événement déjà reçu n’est pas dupliqué et les événements restent triés par id', () => {
  const state = after(
    { type: 'events', runId: 'r1', events: [ev(3), ev(5)] },
    { type: 'events', runId: 'r1', events: [ev(1), ev(3), ev(4)] },
  );
  expect(state.events.r1!.map((e) => e.id)).toEqual([1, 3, 4, 5]);
});

test('un lot sans nouveauté ne change pas l’état', () => {
  const state = after({ type: 'events', runId: 'r1', events: [ev(1)] });
  expect(reduce(state, { type: 'events', runId: 'r1', events: [ev(1)] })).toBe(state);
});

test('un lot vide ouvre le journal', () => {
  expect(after({ type: 'events', runId: 'r1', events: [] }).events).toEqual({ r1: [] });
});

test('un lancement plus ancien n’écrase pas un plus récent', () => {
  const state = after(
    { type: 'run', run: run('r1', { state: 'delivered', updatedAt: 20 }) },
    { type: 'run', run: run('r1', { state: 'running', updatedAt: 10 }) },
    { type: 'loaded', agents: [], runs: [run('r1', { state: 'queued', updatedAt: 5 })] },
  );
  expect(state.runs.r1!.state).toBe('delivered');
});

test('à date égale, le dernier reçu gagne', () => {
  const state = after(
    { type: 'run', run: run('r1', { state: 'queued' }) },
    { type: 'run', run: run('r1', { state: 'running' }) },
  );
  expect(state.runs.r1!.state).toBe('running');
});

test('loaded remplace les agents et fusionne les lancements ; connected suit', () => {
  const state = after(
    { type: 'run', run: run('r1') },
    { type: 'loaded', agents: [agent('fake')], runs: [run('r2')] },
    { type: 'connected', connected: true },
  );
  expect(state.agents.map((a) => a.id)).toEqual(['fake']);
  expect(Object.keys(state.runs).sort()).toEqual(['r1', 'r2']);
  expect(state.connected).toBe(true);
});

test('resync : recharge les lancements puis demande les événements après le dernier id de chaque journal ouvert', async () => {
  let state = after(
    { type: 'run', run: run('r1', { updatedAt: 10 }) },
    { type: 'events', runId: 'r1', events: [ev(1), ev(2)] },
    { type: 'events', runId: 'r2', events: [] },
  );
  const calls: string[] = [];
  const api = {
    agents: async () => [agent('fake')],
    runs: async () => {
      calls.push('runs');
      return [run('r1', { state: 'delivered', updatedAt: 30 }), run('r2', { updatedAt: 30 })];
    },
    run: async (id: string, afterId = 0) => {
      calls.push(`run ${id} ${afterId}`);
      return { run: run(id, { state: 'delivered', updatedAt: 30 }), events: id === 'r1' ? [ev(3)] : [ev(4)] };
    },
  };
  await resync(api, state, (action) => (state = reduce(state, action)));
  expect(calls).toEqual(['runs', 'run r1 2', 'run r2 0']);
  expect(state.runs.r1!.state).toBe('delivered');
  expect(state.events.r1!.map((e) => e.id)).toEqual([1, 2, 3]);
  expect(state.events.r2!.map((e) => e.id)).toEqual([4]);
});

test('resync : un journal refusé (4xx) n’empêche pas les autres, une autre erreur remonte', async () => {
  let state = after({ type: 'events', runId: 'perdu', events: [] }, { type: 'events', runId: 'r2', events: [] });
  const api = (status: number) => ({
    agents: async () => [],
    runs: async () => [],
    run: async (id: string) => {
      if (id === 'perdu') throw new ApiError('Lancement introuvable', status);
      return { run: run(id), events: [ev(7)] };
    },
  });
  const dispatch = (action: Action) => (state = reduce(state, action));
  for (const status of [404, 400, 414]) await resync(api(status), state, dispatch);
  expect(state.events.r2!.map((e) => e.id)).toEqual([7]);
  // Délai dépassé, trop de requêtes et panne serveur sont passagers : à réessayer.
  for (const status of [408, 429, 500]) {
    await expect(resync(api(status), state, dispatch)).rejects.toThrow('Lancement introuvable');
  }
});

test('loaded : faux tant que le Hub n’a pas répondu, même sans aucune fiche', () => {
  expect(initialState.loaded).toBe(false);
  expect(after({ type: 'connected', connected: true }).loaded).toBe(false);
  expect(after({ type: 'loaded', agents: [], runs: [] }).loaded).toBe(true);
});
