import type { CustomInput } from '../../src/agents/perso.js';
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
/** Pour que l'écran de lancement ne reste pas bloqué : un envoi de 10 Mo en 4G faible prend son temps. */
const CREATE_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;
/** Une action (réponse, validation, arrêt…) ne laisse pas non plus ses boutons bloqués. */
const ACTION_TIMEOUT_MS = 20_000;
const ACTION_EXPIRED =
  'Le Hub n’a pas répondu à temps. L’action est peut-être passée, ou non : vérifie l’état avant de recommencer.';
const UNREACHABLE = 'Hub injoignable';

/** `expired` : le message à donner quand c'est le délai de `init.signal` qui a coupé la requête. */
async function request<T>(url: string, init: RequestInit, expired = UNREACHABLE): Promise<T> {
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(url, init);
    body = await res.json().catch(() => null);
  } catch {
    throw new Error(init.signal?.aborted ? expired : UNREACHABLE);
  }
  if (!res.ok) {
    const erreur = (body as { erreur?: unknown } | null)?.erreur;
    throw new ApiError(typeof erreur === 'string' ? erreur : `Erreur ${res.status}`, res.status);
  }
  if (body === null) throw new Error(init.signal?.aborted ? expired : 'Réponse illisible du Hub');
  return body as T;
}

const read = <T>(url: string) => request<T>(url, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });

const post = <T>(url: string, json?: unknown, timeoutMs = ACTION_TIMEOUT_MS, expired = ACTION_EXPIRED, method = 'POST') =>
  request<T>(
    url,
    {
      method,
      ...(json !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
      signal: AbortSignal.timeout(timeoutMs),
    },
    expired,
  );

type AgentsChange = { id: string; agents: AgentView[] };
const agentUrl = (id: string) => `/api/agents/${encodeURIComponent(id)}`;

const runUrl = (id: string) => `/api/runs/${encodeURIComponent(id)}`;

export const api = {
  agents: () => read<AgentView[]>('/api/agents'),
  runs: () => read<Run[]>('/api/runs'),
  skills: () => read<string[]>('/api/skills'),
  saveAgent: (id: string | null, input: CustomInput) =>
    post<AgentsChange>(
      id === null ? '/api/agents' : agentUrl(id),
      input,
      ACTION_TIMEOUT_MS,
      ACTION_EXPIRED,
      id === null ? 'POST' : 'PUT',
    ),
  deleteDiscussion: (id: string) =>
    post<{ id: string }>(`/api/discussions/${encodeURIComponent(id)}`, undefined, ACTION_TIMEOUT_MS, ACTION_EXPIRED, 'DELETE'),
  deleteAgent: (id: string) => post<AgentsChange>(agentUrl(id), undefined, ACTION_TIMEOUT_MS, ACTION_EXPIRED, 'DELETE'),
  run: (id: string, after = 0) => read<{ run: Run; events: Ev[] }>(`${runUrl(id)}?after=${after}`),
  // Le brouillon dit déjà qu'un lancement sans réponse est peut-être parti : le message reste celui du réseau coupé.
  create: (agentId: string, input: Record<string, string>) =>
    post<Run>('/api/runs', { agentId, input }, CREATE_TIMEOUT_MS, UNREACHABLE),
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
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    }),
  files: (id: string) => read<{ name: string; size: number }[]>(`${runUrl(id)}/files`),
  fileUrl: (id: string, name: string) => `${runUrl(id)}/files/download?name=${encodeURIComponent(name)}`,
};

export type Api = typeof api;
