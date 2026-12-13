import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UPLOAD_EXTENSIONS, UPLOAD_MAX_BYTES } from '../../src/hub/files.js';
import { createDrafts, UPLOAD_ACCEPT, UPLOAD_LIMIT } from '../../web/src/drafts.js';
import type { Api } from '../../web/src/api.js';
import { run } from './fabriques.js';

const stored = new Map<string, string>();
beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

/** Des requêtes qu'on fait aboutir ou échouer à la main. */
function fakeApi() {
  const waiting: { resolve: (value: unknown) => void; reject: (err: unknown) => void }[] = [];
  const call = vi.fn(
    () => new Promise<never>((resolve, reject) => waiting.push({ resolve: resolve as (v: unknown) => void, reject })),
  );
  const api = { create: call, upload: call } as unknown as Pick<Api, 'create' | 'upload'>;
  return { api, call, waiting };
}
const settle = () => new Promise((done) => setTimeout(done));
const file = (name: string, size = 3) => ({ name, size }) as File;

test('les limites d’envoi sont celles du serveur', () => {
  expect(UPLOAD_LIMIT).toBe(UPLOAD_MAX_BYTES);
  expect(UPLOAD_ACCEPT.split(',').sort()).toEqual([...UPLOAD_EXTENSIONS].sort());
});

test('la saisie est gardée par agent et retrouvée par une nouvelle page', () => {
  const { api } = fakeApi();
  const drafts = createDrafts(api);
  drafts.write('a', 'idee', 'Bonjour');
  drafts.append('a', 'idee', 'à tous');
  drafts.append('b', 'idee', 'seul');
  expect(createDrafts(api).get('a').values).toEqual({ idee: 'Bonjour à tous' });
  expect(createDrafts(api).get('b').values).toEqual({ idee: 'seul' });
});

test('stockage refusé ou abîmé : la saisie reste en mémoire', () => {
  stored.set('brouillon:a', '{pas du json');
  stored.set('brouillon:b', 'null');
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {},
  });
  const drafts = createDrafts(fakeApi().api);
  expect(drafts.get('a').values).toEqual({});
  expect(drafts.get('b').files).toEqual({});
  drafts.write('a', 'idee', 'Bonjour');
  expect(drafts.get('a').values).toEqual({ idee: 'Bonjour' });
});

test('pièce jointe : en cours, puis gardée ; un refus laisse l’ancienne en place', async () => {
  const { api, waiting } = fakeApi();
  const drafts = createDrafts(api);
  drafts.attach('a', 'cv', file('cv.pdf'));
  expect(drafts.get('a').uploads.cv).toEqual({ sending: 'cv.pdf' });
  waiting[0]!.resolve({ id: 'u1', name: 'cv.pdf' });
  await settle();
  expect(drafts.get('a').uploads.cv).toBeUndefined();
  drafts.attach('a', 'cv', file('virus.exe'));
  waiting[1]!.reject(new Error('Type de fichier non pris en charge'));
  await settle();
  expect(drafts.get('a').uploads.cv).toEqual({ failure: 'Type de fichier non pris en charge' });
  expect(createDrafts(api).get('a').files).toEqual({ cv: { id: 'u1', name: 'cv.pdf' } });
});

test('une pièce retirée ou remplacée pendant son envoi ne revient pas', async () => {
  const { api, waiting } = fakeApi();
  const drafts = createDrafts(api);
  drafts.attach('a', 'cv', file('un.pdf'));
  drafts.detach('a', 'cv');
  waiting[0]!.resolve({ id: 'u1', name: 'un.pdf' });
  await settle();
  expect(drafts.get('a').files).toEqual({});
  drafts.attach('a', 'cv', file('deux.pdf'));
  drafts.attach('a', 'cv', file('trois.pdf'));
  waiting[2]!.resolve({ id: 'u3', name: 'trois.pdf' });
  waiting[1]!.resolve({ id: 'u2', name: 'deux.pdf' });
  await settle();
  expect(drafts.get('a').files).toEqual({ cv: { id: 'u3', name: 'trois.pdf' } });
});

test('fichier trop lourd : refusé sans envoi', () => {
  const { api, call } = fakeApi();
  const drafts = createDrafts(api);
  drafts.attach('a', 'cv', file('gros.pdf', UPLOAD_LIMIT + 1));
  expect(drafts.get('a').uploads.cv).toEqual({ failure: 'Fichier trop lourd (10 Mo au plus)' });
  expect(call).not.toHaveBeenCalled();
});

test('un seul lancement à la fois ; réussi, il vide le brouillon', async () => {
  const { api, call, waiting } = fakeApi();
  const drafts = createDrafts(api);
  drafts.write('a', 'idee', 'Bonjour');
  const done: string[] = [];
  const launch = () => drafts.launch('a', { idee: 'Bonjour' }, (r) => done.push(r.id));
  launch();
  launch();
  expect(call).toHaveBeenCalledOnce();
  expect(drafts.get('a').launching).toBe(true);
  waiting[0]!.resolve(run('r1'));
  await settle();
  expect(done).toEqual(['r1']);
  expect(drafts.get('a')).toMatchObject({ values: {}, launching: false, failure: null });
  expect(stored.has('brouillon:a')).toBe(false);
});

test('lancement refusé ou sans réponse : le brouillon reste et le message le dit', async () => {
  const { api, waiting } = fakeApi();
  const drafts = createDrafts(api);
  drafts.write('a', 'idee', 'Bonjour');
  drafts.launch('a', { idee: 'Bonjour' }, () => {});
  const { ApiError } = await import('../../web/src/api.js');
  waiting[0]!.reject(new ApiError('Entrée invalide : idee', 400));
  await settle();
  expect(drafts.get('a')).toMatchObject({ values: { idee: 'Bonjour' }, launching: false, failure: 'Entrée invalide : idee' });
  drafts.launch('a', { idee: 'Bonjour' }, () => {});
  expect(drafts.get('a').failure).toBeNull();
  waiting[1]!.reject(new Error('Hub injoignable'));
  await settle();
  expect(drafts.get('a').failure).toBe(
    'Hub injoignable. La demande est peut-être partie : regarde l’accueil avant de relancer.',
  );
});
