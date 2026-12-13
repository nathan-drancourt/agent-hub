import type { HubEvent } from '../../src/bus.js';
import type { AgentView } from '../../src/hub/server.js';
import type { Run } from '../../src/runs/repo.js';
import type { Api } from './api.js';

export type Ev = HubEvent & { id: number; ts: number };

export type State = {
  agents: AgentView[];
  runs: Record<string, Run>;
  /** Journaux ouverts, par lancement, triés par id d'événement. */
  events: Record<string, Ev[]>;
  connected: boolean;
  /** Le Hub a répondu au moins une fois : une liste vide est alors une vraie liste vide. */
  loaded: boolean;
};

export type Action =
  | { type: 'loaded'; agents: AgentView[]; runs: Run[] }
  | { type: 'run'; run: Run }
  | { type: 'agents'; agents: AgentView[] }
  | { type: 'events'; runId: string; events: Ev[] }
  | { type: 'close'; runId: string }
  | { type: 'connected'; connected: boolean };

export const initialState: State = { agents: [], runs: {}, events: {}, connected: false, loaded: false };

/** Fusionne des lancements : une version plus ancienne (réponse HTTP en retard) n'écrase rien. */
function mergeRuns(current: Record<string, Run>, incoming: Run[]): Record<string, Run> {
  const runs = { ...current };
  for (const run of incoming) {
    const known = runs[run.id];
    if (!known || known.updatedAt <= run.updatedAt) runs[run.id] = run;
  }
  return runs;
}

export function reduce(state: State, action: Action): State {
  switch (action.type) {
    case 'loaded':
      return { ...state, loaded: true, agents: action.agents, runs: mergeRuns(state.runs, action.runs) };
    case 'run':
      return { ...state, runs: mergeRuns(state.runs, [action.run]) };
    case 'agents':
      return { ...state, agents: action.agents };
    case 'events': {
      const known = state.events[action.runId];
      const ids = new Set(known?.map((e) => e.id));
      const fresh = action.events.filter((e) => !ids.has(e.id));
      if (known && fresh.length === 0) return state;
      const merged = [...(known ?? []), ...fresh].sort((a, b) => a.id - b.id);
      return { ...state, events: { ...state.events, [action.runId]: merged } };
    }
    case 'close': {
      const { [action.runId]: closed, ...events } = state.events;
      return closed ? { ...state, events } : state;
    }
    case 'connected':
      return action.connected === state.connected ? state : { ...state, connected: action.connected };
  }
}

/** Refus 4xx propre à la requête (lien périmé ou mal formé) : réessayer ne changerait rien. 408 et 429 sont passagers. */
export function isClientError(err: unknown): boolean {
  const { status } = err as { status?: unknown };
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Rattrape ce qui a été manqué : agents et lancements, puis pour chaque journal ouvert dans `state` les
 * événements après son dernier id.
 */
export async function resync(
  api: Pick<Api, 'agents' | 'runs' | 'run'>,
  state: State,
  dispatch: (action: Action) => void,
): Promise<void> {
  const [agents, runs] = await Promise.all([api.agents(), api.runs()]);
  dispatch({ type: 'loaded', agents, runs });
  for (const [runId, known] of Object.entries(state.events)) {
    try {
      const { run, events } = await api.run(runId, known.at(-1)?.id ?? 0);
      dispatch({ type: 'run', run });
      dispatch({ type: 'events', runId, events });
    } catch (err) {
      // Un journal refusé ne doit ni priver les autres, ni faire reconnecter l'application en boucle.
      if (!isClientError(err)) throw err;
    }
  }
}
