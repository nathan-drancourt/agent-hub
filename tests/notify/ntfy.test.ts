import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AgentSheet } from '../../src/agents/sheet.js';
import { Bus } from '../../src/bus.js';
import { attachNotifier, encodeHeader, postParDefaut } from '../../src/notify/ntfy.js';
import type { Run } from '../../src/runs/repo.js';
import type { RunState } from '../../src/runs/state.js';

const URL_NTFY = 'https://ntfy.example/sujet-prive';

const sheet = { id: 'redacteur', nom: 'Rédacteur' } as AgentSheet;

type Envoi = { url: string; body: string; headers: Record<string, string> };

let bus: Bus;
let envois: Envoi[];
let post: (url: string, body: string, headers: Record<string, string>) => Promise<void>;

function run(state: RunState, patch: Partial<Run> = {}): Run {
  return {
    id: 'run-1',
    agentId: 'redacteur',
    state,
    input: {},
    sessionId: null,
    pendingPrompt: null,
    outcomeText: null,
    error: null,
    resumeAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

beforeEach(() => {
  bus = new Bus();
  envois = [];
  post = async (url, body, headers) => {
    envois.push({ url, body, headers });
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('waiting_user : question', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('waiting_user', { outcomeText: 'Quel ton veux-tu ?' }));
  expect(envois).toEqual([
    { url: URL_NTFY, body: 'Quel ton veux-tu ?', headers: { Title: 'Rédacteur a une question' } },
  ]);
});

test('waiting_user : question tronquée à 200 caractères', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('waiting_user', { outcomeText: 'é'.repeat(250) }));
  expect(envois[0].body).toBe('é'.repeat(200));
});

test('delivered : 200 premiers caractères du livrable', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('delivered', { outcomeText: 'x'.repeat(199) + '😀' + 'y'.repeat(50) }));
  expect(envois).toEqual([
    { url: URL_NTFY, body: 'x'.repeat(199) + '😀', headers: { Title: 'Rédacteur : livrable prêt' } },
  ]);
});

test('delivered sans texte : corps vide', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('delivered'));
  expect(envois[0].body).toBe('');
});

test('error : message d’erreur', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('error', { error: 'Délai dépassé' }));
  expect(envois).toEqual([
    { url: URL_NTFY, body: 'Délai dépassé', headers: { Title: 'Rédacteur : erreur' } },
  ]);
});

test('quota_paused : heure locale de reprise', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  const resumeAt = new Date(2026, 11, 11, 14, 5).getTime();
  bus.emit('run', run('quota_paused', { resumeAt }));
  expect(envois).toEqual([
    {
      url: URL_NTFY,
      body: "Limite d'abonnement atteinte, reprise vers 14:05",
      headers: { Title: 'Rédacteur en pause' },
    },
  ]);
});

test('agent inconnu : identifiant utilisé comme nom', () => {
  attachNotifier(bus, new Map(), URL_NTFY, post);
  bus.emit('run', run('error', { agentId: 'fantome', error: 'boum' }));
  expect(envois[0].headers.Title).toBe('fantome : erreur');
});

test('autres états : aucune notification', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('queued'));
  bus.emit('run', run('running'));
  expect(envois).toEqual([]);
});

test('pas de double envoi si l’état ne change pas', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('waiting_user', { outcomeText: 'Q ?' }));
  bus.emit('run', run('waiting_user', { outcomeText: 'Q ?' }));
  expect(envois).toHaveLength(1);
});

test('deuxième question après reprise : deux envois', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('waiting_user', { outcomeText: 'Q1 ?' }));
  bus.emit('run', run('queued'));
  bus.emit('run', run('running'));
  bus.emit('run', run('waiting_user', { outcomeText: 'Q2 ?' }));
  expect(envois.map((e) => e.body)).toEqual(['Q1 ?', 'Q2 ?']);
});

test('ntfyUrl nul : aucune requête', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), null, post);
  bus.emit('run', run('delivered', { outcomeText: 'fini' }));
  expect(envois).toEqual([]);
});

test('erreur réseau avalée et journalisée sans URL', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, async () => {
    throw new Error('connexion refusée');
  });
  expect(() => bus.emit('run', run('error', { error: 'x' }))).not.toThrow();
  await new Promise((r) => setTimeout(r, 0));
  expect(log).toHaveBeenCalledWith('ntfy :', 'connexion refusée');
  expect(JSON.stringify(log.mock.calls)).not.toContain(URL_NTFY);
});

test('erreur synchrone de post avalée', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, () => {
    throw new Error('panne');
  });
  expect(() => bus.emit('run', run('error', { error: 'x' }))).not.toThrow();
  expect(log).toHaveBeenCalledWith('ntfy :', 'panne');
});

test('encodeHeader : RFC 2047 pour le non-ASCII, ASCII inchangé', () => {
  expect(encodeHeader('livrable prêt')).toBe('=?UTF-8?B?bGl2cmFibGUgcHLDqnQ=?=');
  expect(encodeHeader('livrable pret')).toBe('livrable pret');
});

test('URL présente dans le message d’une erreur de post : masquée dans le journal', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, async (url) => {
    throw new Error(`échec vers ${url} puis ${url}`);
  });
  bus.emit('run', run('error', { error: 'x' }));
  await new Promise((r) => setTimeout(r, 0));
  expect(log).toHaveBeenCalledWith('ntfy :', 'échec vers <url ntfy> puis <url ntfy>');
  expect(JSON.stringify(log.mock.calls)).not.toContain(URL_NTFY);
});

test('postParDefaut : erreur fetch contenant l’URL → message fixe sans URL', async () => {
  const url = 'https://u:secret@ntfy.example/topic';
  vi.stubGlobal('fetch', async () => {
    throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${url}`, {
      cause: { code: 'ERR_INVALID_URL' },
    });
  });
  const err = await postParDefaut(url, 'corps', { Title: 'x' }).catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toBe("Échec de l'envoi ntfy (ERR_INVALID_URL)");
  expect((err as Error).message).not.toContain('secret');
});

test('postParDefaut : réponse 500 → exception', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 500 }));
  await expect(postParDefaut(URL_NTFY, 'corps', { Title: 'x' })).rejects.toThrow('ntfy a répondu 500');
});

test('postParDefaut : titre non ASCII encodé en RFC 2047', async () => {
  const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  await postParDefaut(URL_NTFY, 'corps', { Title: 'livrable prêt' });
  expect(fetchMock).toHaveBeenCalledWith(URL_NTFY, {
    method: 'POST',
    body: 'corps',
    headers: { Title: '=?UTF-8?B?bGl2cmFibGUgcHLDqnQ=?=' },
  });
});

test('état terminal : entrée oubliée, sans notification', () => {
  attachNotifier(bus, new Map([['redacteur', sheet]]), URL_NTFY, post);
  bus.emit('run', run('delivered', { outcomeText: 'fini' }));
  bus.emit('run', run('validated'));
  bus.emit('run', run('validated'));
  expect(envois).toHaveLength(1);
});

test('en-tête Click = <publicUrl>/#/run/<id>, absent sans publicUrl', () => {
  const sheets = new Map([['redacteur', sheet]]);
  attachNotifier(bus, sheets, URL_NTFY, post, 'https://hub.example.ts.net');
  bus.emit('run', run('delivered', { outcomeText: 'fini' }));
  expect(envois[0].headers).toEqual({
    Title: 'Rédacteur : livrable prêt',
    Click: 'https://hub.example.ts.net/#/run/run-1',
  });
  bus = new Bus();
  envois = [];
  attachNotifier(bus, sheets, URL_NTFY, post, null);
  bus.emit('run', run('delivered', { outcomeText: 'fini' }));
  expect(envois[0].headers).toEqual({ Title: 'Rédacteur : livrable prêt' });
});
