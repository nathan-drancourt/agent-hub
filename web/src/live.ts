import type { AgentView } from '../../src/hub/server.js';
import type { Run } from '../../src/runs/repo.js';
import type { Api } from './api.js';
import { initialState, isClientError, reduce, resync, type Action, type Ev, type State } from './store.js';

/** La partie d'un `WebSocket` utilisée ici. */
export type Socket = {
  onopen: (() => void) | null;
  onmessage: ((message: { data: string }) => void) | null;
  onclose: (() => void) | null;
  close(): void;
};

type Message = { type: 'agents'; agents: AgentView[] } | { type: 'run'; run: Run } | { type: 'event'; runId: string; event: Ev };

const MIN_DELAY_MS = 1_000;
const MAX_DELAY_MS = 15_000;

/** État en direct du Hub : un WebSocket, rattrapé par l'API à chaque (re)connexion. */
export function createHub(api: Pick<Api, 'agents' | 'runs' | 'run'>, openSocket: () => Socket) {
  let state = initialState;
  const listeners = new Set<() => void>();
  /** Journaux dont l'historique n'est pas sûr d'être complet : à redemander depuis le début. */
  const partial = new Set<string>();
  /** Nombre de fermetures de chaque journal : une réponse demandée avant la dernière est périmée. */
  const closings = new Map<string, number>();
  const closingsOf = (runId: string): number => closings.get(runId) ?? 0;
  let socket: Socket | null = null;
  /** `socket` une fois ouverte, donc abonnée aux événements ; null pendant la connexion ou hors connexion. */
  let subscribed: Socket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = MIN_DELAY_MS;
  let started = false;

  const dispatch = (action: Action): void => {
    const next = reduce(state, action);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const drop = (): void => {
    clearTimeout(timer);
    subscribed = null;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  };

  const retry = (): void => {
    drop();
    dispatch({ type: 'connected', connected: false });
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, MAX_DELAY_MS);
  };

  const sync = async (current: Socket): Promise<void> => {
    const journals = Object.entries(state.events).map(([id, events]) => [id, partial.has(id) ? [] : events] as const);
    // Marqués avant toute attente : tant que le rattrapage n'a pas abouti, des événements en direct peuvent
    // s'ajouter après le trou et le dernier id ne suffit plus, y compris pour une resynchronisation concurrente.
    for (const [id] of journals) partial.add(id);
    const before = new Map(journals.map(([id]) => [id, closingsOf(id)]));
    const closed = (id: string) => closingsOf(id) !== before.get(id);
    try {
      await resync(api, { ...state, events: Object.fromEntries(journals) }, (action) => {
        if (action.type === 'events' && closed(action.runId)) return;
        dispatch(action);
      });
      // Socket remplacée entre-temps : c'est à la resynchronisation suivante de conclure.
      if (socket !== current) return;
      for (const [id] of journals) if (!closed(id)) partial.delete(id);
      delay = MIN_DELAY_MS;
    } catch {
      if (socket === current) retry();
    }
  };

  const receive = (data: string): void => {
    let message: Message;
    try {
      message = JSON.parse(data) as Message;
    } catch {
      return;
    }
    if (message.type === 'agents') dispatch({ type: 'agents', agents: message.agents });
    else if (message.type === 'run') dispatch({ type: 'run', run: message.run });
    else if (message.type === 'event' && message.runId in state.events) {
      dispatch({ type: 'events', runId: message.runId, events: [message.event] });
    }
  };

  function connect(): void {
    drop();
    const current = openSocket();
    socket = current;
    current.onopen = () => {
      subscribed = current;
      dispatch({ type: 'connected', connected: true });
      void sync(current);
    };
    current.onmessage = (message) => receive(message.data);
    current.onclose = retry;
  }

  return {
    getState: (): State => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start(): void {
      started = true;
      connect();
    },
    stop(): void {
      started = false;
      drop();
    },
    /** Retour au premier plan : la socket peut être morte sans le savoir, on en ouvre une autre. */
    wake(): void {
      if (!started) return;
      delay = MIN_DELAY_MS;
      dispatch({ type: 'connected', connected: false });
      connect();
    },
    /** Ouvre le journal d'un lancement : historique, puis événements en direct. */
    loadEvents(runId: string): void {
      if (runId in state.events && !partial.has(runId)) return;
      partial.add(runId);
      dispatch({ type: 'events', runId, events: [] });
      const atRequest = subscribed;
      const asked = closingsOf(runId);
      api.run(runId).then(
        ({ run, events }) => {
          dispatch({ type: 'run', run });
          if (closingsOf(runId) !== asked) return;
          dispatch({ type: 'events', runId, events });
          // L'historique ne rejoint le direct que si la même socket était déjà ouverte à la demande ; sinon des
          // événements ont pu passer entre les deux, et seul un rattrapage lèvera la marque.
          if (atRequest !== null && subscribed === atRequest) partial.delete(runId);
        },
        (err: unknown) => {
          if (!isClientError(err) && socket) retry();
        },
      );
    },
    /**
     * Range le lancement renvoyé par une action : le message du direct peut ne jamais arriver. Seulement s'il est
     * strictement plus récent, pour qu'une réponse « en file » n'écrase pas un « en cours » de la même milliseconde.
     */
    applyResponse(run: Run): void {
      const known = state.runs[run.id];
      if (!known || known.updatedAt < run.updatedAt) dispatch({ type: 'run', run });
    },
    /** Range la liste renvoyée après une création, une modification ou une suppression. */
    applyAgents(agents: AgentView[]): void {
      dispatch({ type: 'agents', agents });
    },
    /** Referme un journal en quittant son écran : plus de direct ni de rattrapage pour lui. */
    closeEvents(runId: string): void {
      closings.set(runId, closingsOf(runId) + 1);
      partial.delete(runId);
      dispatch({ type: 'close', runId });
    },
  };
}
