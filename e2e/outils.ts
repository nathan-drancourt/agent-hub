import { expect, type APIRequestContext } from '@playwright/test';
import type { Run } from '../src/runs/repo.js';

const TERMINE = new Set(['validated', 'rejected', 'cancelled']);

/** Un seul Hub pour tous les tests : chacun part d'un bureau vide. */
export async function viderLeBureau(request: APIRequestContext): Promise<void> {
  const runs = (await (await request.get('/api/runs')).json()) as Run[];
  for (const run of runs.filter((r) => !TERMINE.has(r.state))) {
    const res = await request.post(`/api/runs/${run.id}/${run.state === 'delivered' ? 'reject' : 'cancel'}`);
    expect(res.ok()).toBe(true);
  }
}

export async function lancer(request: APIRequestContext, idee: string, agentId = 'factice'): Promise<Run> {
  const upload = await request.post('/api/files?name=note.txt', {
    headers: { 'content-type': 'application/octet-stream' },
    data: Buffer.from('note de démonstration'),
  });
  const { id } = (await upload.json()) as { id: string };
  const input = agentId === 'factice' ? { idee, format: 'court', piece: id } : { idee };
  const res = await request.post('/api/runs', { data: { agentId, input } });
  expect(res.status()).toBe(201);
  return (await res.json()) as Run;
}

export async function lire(request: APIRequestContext, id: string): Promise<Run> {
  return ((await (await request.get(`/api/runs/${id}`)).json()) as { run: Run }).run;
}
