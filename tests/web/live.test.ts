import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Run } from '../../src/runs/repo.js';
import { ApiError, type Api } from '../../web/src/api.js';
import { createHub, type Socket } from '../../web/src/live.js';
import type { Ev } from '../../web/src/store.js';
import { agent, ev, run } from './fabriques.js';

type FakeSocket = Socket & { closed: boolean };

let sockets: FakeSocket[];
let runs: Run[];
let journal: Ev[];
let calls: string[];
let down: boolean;
/** Réponses d’historique retenues, à libérer ou à faire échouer une par une ; null : réponse immédiate. */
let held: { resolve: () => void; reject: (err: Error) => void }[] | null;

const api: Pick<Api, 'agents' | 'runs' | 'run'> = {
  agents: async () => [agent('fake')],
  runs: async () => {
    if (down) throw new Error('Hub injoignable');
    return runs;
  },
  run: async (id, after = 0) => {
    calls.push(`${id} ${after}`);
    if (down) throw new Error('Hub injoignable');
    const found = runs.find((r) => r.id === id);
    if (!found) throw new ApiError('Lancement introuvable', id.startsWith('long') ? 414 : 404);
    // Comme le serveur : la réponse reflète le journal au moment de la demande.
    const response = { run: found, events: journal.filter((e) => e.id > after) };
    if (held) await new Promise<void>((resolve, reject) => held!.push({ resolve, reject }));
    return response;
  },
};

const openSocket = (): Socket => {
  const socket: FakeSocket = {
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    close() {
      this.closed = true;
    },
  };
  sockets.push(socket);
  return socket;
};

const flush = () => vi.advanceTimersByTimeAsync(0);
const last = () => sockets.at(-1)!;
const open = async () => {
  last().onopen!();
  await flush();
};
const push = (message: unknown) => last().onmessage!({ data: JSON.stringify(message) });
const ids = (hub: ReturnType<typeof createHub>, id: string) => hub.getState().events[id]?.map((e) => e.id);

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  calls = [];
  down = false;
  held = null;
  runs = [run('r1', { updatedAt: 10 })];
  journal = [ev(1), ev(2)];
});

afterEach(() => vi.useRealTimers());

const started = async () => {
  const hub = createHub(api, openSocket);
  hub.start();
  await open();
  return hub;
};

test('à l’ouverture : connecté, agents et lancements chargés, abonnés prévenus', async () => {
  const hub = createHub(api, openSocket);
  const listener = vi.fn();
  const unsubscribe = hub.subscribe(listener);
  expect(hub.getState().connected).toBe(false);
  hub.start();
  await open();
  expect(hub.getState()).toMatchObject({ connected: true, agents: [{ id: 'fake' }] });
  expect(hub.getState().runs.r1!.state).toBe('running');
  expect(listener).toHaveBeenCalled();
  unsubscribe();
  listener.mockClear();
  push({ type: 'run', run: run('r1', { state: 'delivered', updatedAt: 20 }) });
  expect(listener).not.toHaveBeenCalled();
  expect(hub.getState().runs.r1!.state).toBe('delivered');
});

test('événements en direct gardés seulement pour les journaux ouverts', async () => {
  const hub = await started();
  push({ type: 'event', runId: 'r1', event: ev(3) });
  expect(hub.getState().events).toEqual({});
  hub.loadEvents('r1');
  // Reçu pendant le chargement de l'historique : gardé.
  push({ type: 'event', runId: 'r1', event: ev(3) });
  await flush();
  expect(ids(hub, 'r1')).toEqual([1, 2, 3]);
  hub.loadEvents('r1');
  await flush();
  expect(calls).toEqual(['r1 0']);
});

test('journal demandé avant le démarrage : chargé à l’ouverture', async () => {
  down = true;
  const hub = createHub(api, openSocket);
  hub.loadEvents('r1');
  await flush();
  down = false;
  hub.start();
  await open();
  expect(ids(hub, 'r1')).toEqual([1, 2]);
});

test('message illisible ignoré', async () => {
  await started();
  expect(() => last().onmessage!({ data: 'pas du json' })).not.toThrow();
});

test('reconnexion avec un délai croissant, de 1 s à 15 s, remis à zéro après une resynchronisation', async () => {
  const hub = await started();
  for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
    const count = sockets.length;
    last().onclose!();
    expect(hub.getState().connected).toBe(false);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(sockets).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(count + 1);
  }
  await open();
  const count = sockets.length;
  last().onclose!();
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets).toHaveLength(count + 1);
});

test('après une coupure, le lancement livré pendant ce temps n’est plus « en cours » et le journal est complété', async () => {
  const hub = await started();
  hub.loadEvents('r1');
  await flush();
  last().onclose!();
  runs = [run('r1', { state: 'delivered', updatedAt: 50 })];
  journal = [...journal, ev(3)];
  await vi.advanceTimersByTimeAsync(1000);
  await open();
  expect(hub.getState().runs.r1!.state).toBe('delivered');
  expect(ids(hub, 'r1')).toEqual([1, 2, 3]);
  expect(calls).toEqual(['r1 0', 'r1 2']);
});

test('retour au premier plan : la socket morte est remplacée et tout est resynchronisé', async () => {
  const hub = await started();
  runs = [run('r1', { state: 'delivered', updatedAt: 50 })];
  const dead = last();
  hub.wake();
  expect(dead.closed).toBe(true);
  expect(dead.onclose).toBeNull();
  expect(sockets).toHaveLength(2);
  await open();
  expect(hub.getState().runs.r1!.state).toBe('delivered');
});

test('resynchronisation en échec : nouvelle tentative, et le journal est redemandé en entier', async () => {
  const hub = await started();
  hub.loadEvents('r1');
  await flush();
  last().onclose!();
  await vi.advanceTimersByTimeAsync(1000);
  down = true;
  journal = [...journal, ev(3), ev(4)];
  await open();
  expect(hub.getState().connected).toBe(false);
  expect(last().closed).toBe(true);
  down = false;
  await vi.advanceTimersByTimeAsync(2000);
  // Un événement en direct arrive avant la resynchronisation : il ne doit pas masquer le trou.
  journal = [...journal, ev(5)];
  calls = [];
  last().onmessage!({ data: JSON.stringify({ type: 'event', runId: 'r1', event: ev(5) }) });
  await open();
  expect(calls).toEqual(['r1 0']);
  expect(ids(hub, 'r1')).toEqual([1, 2, 3, 4, 5]);
});

test('historique en échec : la connexion est refaite et le journal redemandé', async () => {
  const hub = await started();
  down = true;
  hub.loadEvents('r1');
  await flush();
  expect(hub.getState().connected).toBe(false);
  down = false;
  await vi.advanceTimersByTimeAsync(1000);
  await open();
  expect(ids(hub, 'r1')).toEqual([1, 2]);
});

test('deux resynchronisations qui se chevauchent : aucun événement perdu', async () => {
  const hub = await started();
  hub.loadEvents('r1');
  await flush();
  last().onclose!();
  // Les événements 3 et 4 passent pendant la coupure.
  journal = [...journal, ev(3), ev(4)];
  await vi.advanceTimersByTimeAsync(1000);
  held = [];
  await open();
  journal = [...journal, ev(5)];
  push({ type: 'event', runId: 'r1', event: ev(5) });
  // Une seconde socket s’ouvre avant que la première resynchronisation ait échoué.
  hub.wake();
  await open();
  const [first, second] = held;
  held = null;
  first!.reject(new Error('Hub injoignable'));
  await flush();
  second!.resolve();
  await flush();
  expect(ids(hub, 'r1')).toEqual([1, 2, 3, 4, 5]);
});

test('historique arrivé après un changement de socket : le journal reste à vérifier', async () => {
  const hub = await started();
  held = [];
  hub.loadEvents('r1');
  await flush();
  last().onclose!();
  journal = [...journal, ev(3), ev(4)];
  await vi.advanceTimersByTimeAsync(1000);
  await open();
  journal = [...journal, ev(5)];
  push({ type: 'event', runId: 'r1', event: ev(5) });
  const [history, catchUp] = held;
  held = null;
  history!.resolve();
  await flush();
  catchUp!.reject(new Error('Hub injoignable'));
  await vi.advanceTimersByTimeAsync(2000);
  await open();
  expect(ids(hub, 'r1')).toEqual([1, 2, 3, 4, 5]);
});

test.each([
  ['au retour au premier plan', (hub: ReturnType<typeof createHub>) => hub.wake()],
  ['après un arrêt puis un redémarrage', (hub: ReturnType<typeof createHub>) => (hub.stop(), hub.start())],
])('historique demandé pendant la connexion (%s) : aucun événement perdu', async (_nom, reconnect) => {
  const hub = await started();
  reconnect(hub);
  held = [];
  hub.loadEvents('r1');
  await flush();
  // Émis avant l'abonnement de la nouvelle socket.
  journal = [...journal, ev(3), ev(4)];
  await open();
  journal = [...journal, ev(5)];
  push({ type: 'event', runId: 'r1', event: ev(5) });
  const [history, catchUp] = held;
  held = null;
  history!.resolve();
  await flush();
  catchUp!.reject(new Error('Hub injoignable'));
  await vi.advanceTimersByTimeAsync(1000);
  await open();
  expect(ids(hub, 'r1')).toEqual([1, 2, 3, 4, 5]);
});

test.each(['inconnu', 'long'])('lancement refusé (%s) : la connexion reste en place', async (id) => {
  const hub = await started();
  hub.loadEvents(id);
  await flush();
  expect(hub.getState().connected).toBe(true);
  expect(sockets).toHaveLength(1);
});

test('stop() ferme la socket et annule la reconnexion ; start() repart', async () => {
  const hub = await started();
  last().onclose!();
  hub.stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
  hub.wake();
  expect(sockets).toHaveLength(1);
  hub.start();
  expect(sockets).toHaveLength(2);
  hub.stop();
  expect(last().closed).toBe(true);
});

test('un journal refermé ne suit plus le direct et ne se redemande plus', async () => {
  const hub = await started();
  hub.loadEvents('r1');
  await flush();
  hub.closeEvents('r1');
  expect(ids(hub, 'r1')).toBeUndefined();
  push({ type: 'event', runId: 'r1', event: ev(3) });
  expect(ids(hub, 'r1')).toBeUndefined();
  calls = [];
  hub.wake();
  await open();
  expect(calls).toEqual([]);
});

test('une réponse en retard ne rouvre pas un journal refermé, et la réouverture repart du début', async () => {
  const hub = await started();
  held = [];
  hub.loadEvents('r1');
  hub.closeEvents('r1');
  held[0]!.resolve();
  await flush();
  expect(ids(hub, 'r1')).toBeUndefined();
  held = null;
  calls = [];
  hub.loadEvents('r1');
  await flush();
  expect(calls).toEqual(['r1 0']);
  expect(ids(hub, 'r1')).toEqual([1, 2]);
});

test('un rattrapage en cours ne rouvre pas un journal refermé', async () => {
  const hub = await started();
  hub.loadEvents('r1');
  await flush();
  held = [];
  hub.wake();
  await open();
  hub.closeEvents('r1');
  held[0]!.resolve();
  await flush();
  expect(ids(hub, 'r1')).toBeUndefined();
});

test('la réponse d’une action est rangée sans attendre le direct, seulement si elle est plus récente', async () => {
  runs = [run('r1', { state: 'delivered', updatedAt: 10 })];
  const hub = await started();
  const state = () => hub.getState().runs.r1!.state;
  hub.applyResponse(run('r1', { state: 'queued', updatedAt: 9 }));
  expect(state()).toBe('delivered');
  // Même milliseconde : la réponse « en file » ne doit pas écraser ce que le direct a déjà dit.
  hub.applyResponse(run('r1', { state: 'queued', updatedAt: 10 }));
  expect(state()).toBe('delivered');
  hub.applyResponse(run('r1', { state: 'validated', updatedAt: 11 }));
  expect(state()).toBe('validated');
  hub.applyResponse(run('r2', { updatedAt: 1 }));
  expect(hub.getState().runs.r2).toBeDefined();
});

test('un agent créé ailleurs apparaît sans recharger', async () => {
  const sockets: Socket[] = [];
  const hub = createHub(api, () => {
    const socket: Socket = { onopen: null, onmessage: null, onclose: null, close: () => {} };
    sockets.push(socket);
    return socket;
  });
  hub.start();
  sockets[0]!.onmessage!({ data: JSON.stringify({ type: 'agents', agents: [agent('perso-veille')] }) });
  expect(hub.getState().agents.map((a) => a.id)).toEqual(['perso-veille']);
  hub.stop();
});
