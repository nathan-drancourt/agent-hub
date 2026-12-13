import type { AgentView } from '../../src/hub/server.js';
import type { Run } from '../../src/runs/repo.js';
import type { Ev } from '../../web/src/store.js';

export const agent = (id: string, extra: Partial<AgentView> = {}): AgentView => ({
  id,
  nom: `Agent ${id}`,
  couleur: '#000000',
  skills: [],
  entrees: [],
  livrable: 'texte',
  planification: null,
  modifiable: false,
  conversation: false,
  ...extra,
});

export const run = (id: string, extra: Partial<Run> = {}): Run => ({
  id,
  agentId: 'fake',
  state: 'running',
  input: {},
  sessionId: null,
  pendingPrompt: null,
  outcomeText: null,
  error: null,
  resumeAt: null,
  createdAt: 1000,
  updatedAt: 1000,
  ...extra,
});

export const ev = (id: number, kind: Ev['kind'] = 'text', payload: Record<string, unknown> = {}): Ev => ({
  id,
  ts: id,
  kind,
  payload,
});
