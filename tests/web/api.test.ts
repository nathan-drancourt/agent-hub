import { afterEach, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../web/src/api.js';

const answer = (body: string, status = 200) => {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(body, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('un refus de l’API devient une erreur avec son message et son statut', async () => {
  answer('{"erreur":"Le texte est vide"}', 400);
  const failure = await api.answer('r1', '').catch((err: unknown) => err);
  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({ message: 'Le texte est vide', status: 400 });
});

test('réponse illisible ou réseau coupé : message en français', async () => {
  answer('<html>', 502);
  await expect(api.agents()).rejects.toThrow('Erreur 502');
  answer('<html>');
  await expect(api.agents()).rejects.toThrow('Réponse illisible du Hub');
  vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('Failed to fetch')));
  await expect(api.runs()).rejects.toThrow('Hub injoignable');
});

test('requêtes : adresses, méthodes et corps attendus par le serveur', async () => {
  const fetch = answer('{}');
  await api.run('a/b', 12);
  await api.create('fake', { idee: 'x' });
  await api.retouch('r1', 'court');
  await api.validate('r1');
  await api.upload(new File(['abc'], 'été & co.txt'));
  await api.files('r1');
  expect(fetch.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url])).toEqual([
    ['GET', '/api/runs/a%2Fb?after=12'],
    ['POST', '/api/runs'],
    ['POST', '/api/runs/r1/retouch'],
    ['POST', '/api/runs/r1/validate'],
    ['POST', '/api/files?name=%C3%A9t%C3%A9%20%26%20co.txt'],
    ['GET', '/api/runs/r1/files'],
  ]);
  expect(fetch.mock.calls[1]![1]!.body).toBe('{"agentId":"fake","input":{"idee":"x"}}');
  expect(fetch.mock.calls[2]![1]!.body).toBe('{"text":"court"}');
  expect(fetch.mock.calls[3]![1]!.body).toBeUndefined();
  expect(fetch.mock.calls[4]![1]!.headers).toEqual({ 'content-type': 'application/octet-stream' });
});

test('envoi et lancement sont abandonnés après un délai, pour ne pas bloquer l’écran', async () => {
  const fetch = answer('{}');
  await api.create('fake', { idee: 'x' });
  await api.upload(new File(['abc'], 'a.txt'));
  for (const [, init] of fetch.mock.calls) expect(init!.signal).toBeInstanceOf(AbortSignal);
});

/** Des requêtes sans réponse, et des délais que le test fait expirer lui-même. */
const hang = () => {
  const delays: number[] = [];
  const controllers: AbortController[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    delays.push(ms);
    controllers.push(controller);
    return controller.signal;
  });
  vi.stubGlobal(
    'fetch',
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('abort')))),
  );
  const expire = () => controllers.forEach((c) => c.abort());
  return { delays, expire };
};

const EXPIRED = 'Le Hub n’a pas répondu à temps. L’action est peut-être passée, ou non : vérifie l’état avant de recommencer.';

test('une action sans réponse est abandonnée après 20 s et dit qu’elle est peut-être passée', async () => {
  const { delays, expire } = hang();
  const actions = [
    api.answer('r1', 'oui'),
    api.retouch('r1', 'court'),
    api.cancel('r1'),
    api.validate('r1'),
    api.reject('r1'),
    api.retry('r1'),
  ].map((action) => expect(action).rejects.toThrow(EXPIRED));
  expect(delays).toEqual(Array(6).fill(20_000));
  expire();
  await Promise.all(actions);
}, 1_000);

test('délai expiré pendant la lecture de la réponse : même message', async () => {
  const controller = new AbortController();
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    status: 200,
    json: async () => {
      controller.abort();
      throw new Error('abort');
    },
  }));
  await expect(api.validate('r1')).rejects.toThrow(EXPIRED);
});

test('lancement et envoi gardent leurs délais et leur message', async () => {
  const { delays, expire } = hang();
  const pending = [api.create('fake', {}), api.upload(new File(['abc'], 'a.txt'))].map((p) =>
    expect(p).rejects.toThrow(/^Hub injoignable$/),
  );
  expect(delays).toEqual([20_000, 120_000]);
  expire();
  await Promise.all(pending);
});
