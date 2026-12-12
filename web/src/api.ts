import type { AgentView } from '../../src/hub/server.js';
import type { Run } from '../../src/runs/repo.js';
import type { Ev } from './store.js';

/** Refus de l'API : message français du serveur et statut HTTP. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Au-delà, une lecture est abandonnée : après un réveil du téléphone, une requête peut ne jamais aboutir. */
const READ_TIMEOUT_MS = 15_000;

async function request<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(url, init);
    body = await res.json().catch(() => null);
  } catch {
    throw new Error('Hub injoignable');
  }
  if (!res.ok) {
    const erreur = (body as { erreur?: unknown } | null)?.erreur;
    throw new ApiError(typeof erreur === 'string' ? erreur : `Erreur ${res.status}`, res.status);
  }
  if (body === null) throw new Error('Réponse illisible du Hub');
  return body as T;
}

const read = <T>(url: string) => request<T>(url, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });

const post = <T>(url: string, json?: unknown) =>
  request<T>(
    url,
    json === undefined
      ? { method: 'POST' }
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) },
  );

const runUrl = (id: string) => `/api/runs/${encodeURIComponent(id)}`;

export const api = {
  agents: () => read<AgentView[]>('/api/agents'),
  runs: () => read<Run[]>('/api/runs'),
  run: (id: string, after = 0) => read<{ run: Run; events: Ev[] }>(`${runUrl(id)}?after=${after}`),
  create: (agentId: string, input: Record<string, string>) => post<Run>('/api/runs', { agentId, input }),
  answer: (id: string, text: string) => post<Run>(`${runUrl(id)}/answer`, { text }),
  retouch: (id: string, text: string) => post<Run>(`${runUrl(id)}/retouch`, { text }),
  cancel: (id: string) => post<Run>(`${runUrl(id)}/cancel`),
  validate: (id: string) => post<Run>(`${runUrl(id)}/validate`),
  reject: (id: string) => post<Run>(`${runUrl(id)}/reject`),
  retry: (id: string) => post<Run>(`${runUrl(id)}/retry`),
  upload: (file: File) =>
    request<{ id: string; name: string }>(`/api/files?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    }),
  files: (id: string) => read<{ name: string; size: number }[]>(`${runUrl(id)}/files`),
  fileUrl: (id: string, name: string) => `${runUrl(id)}/files/download?name=${encodeURIComponent(name)}`,
};

export type Api = typeof api;
