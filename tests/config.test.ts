import path from 'node:path';
import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';

test('valeurs par défaut', () => {
  const c = loadConfig({ HOST: '100.64.0.5' });
  expect(c).toMatchObject({ port: 8787, maxConcurrent: 1, quotaRetryMinutes: 30, ntfyUrl: null });
});
test('HOST obligatoire, avec la valeur attendue derrière le proxy HTTPS', () => {
  for (const env of [{}, { HOST: '' }]) {
    expect(() => loadConfig(env)).toThrow('HOST est obligatoire (127.0.0.1 derrière le proxy HTTPS)');
  }
});
test('MAX_CONCURRENT > 2 refusé', () =>
  expect(() => loadConfig({ HOST: 'x', MAX_CONCURRENT: '3' })).toThrow(/MAX_CONCURRENT/));
test('PORT 0 accepté (port choisi par le système)', () =>
  expect(loadConfig({ HOST: 'x', PORT: '0' }).port).toBe(0));
test('PORT hors plage refusé', () =>
  expect(() => loadConfig({ HOST: 'x', PORT: '65536' })).toThrow(/PORT/));

test('PUBLIC_URL absente : publicUrl nul', () => expect(loadConfig({ HOST: 'x' }).publicUrl).toBeNull());
test('PUBLIC_URL : http ou https, sans barre finale', () => {
  expect(loadConfig({ HOST: 'x', PUBLIC_URL: 'https://hub.example.ts.net/' }).publicUrl).toBe('https://hub.example.ts.net');
  expect(loadConfig({ HOST: 'x', PUBLIC_URL: 'http://Hub.Local:8787//' }).publicUrl).toBe('http://hub.local:8787');
  expect(loadConfig({ HOST: 'x', PUBLIC_URL: 'https://hub.example/agents/' }).publicUrl).toBe('https://hub.example/agents');
});
test('PUBLIC_URL d’un autre protocole ou illisible refusée', () => {
  for (const PUBLIC_URL of ['ftp://hub.example', 'hub.example.ts.net', 'javascript:alert(1)', '']) {
    expect(() => loadConfig({ HOST: 'x', PUBLIC_URL })).toThrow(/PUBLIC_URL/);
  }
});

test('FILES_DIR : dossier des pièces jointes, avec valeur par défaut', () => {
  expect(loadConfig({ HOST: 'x' }).filesDir).toBe('/var/lib/agent-hub/files');
  expect(loadConfig({ HOST: 'x' }).persoDir).toBe('/var/lib/agent-hub/perso');
  expect(loadConfig({ HOST: 'x' }).discussionsDir).toBe('/var/lib/agent-hub/discussions');
  expect(loadConfig({ HOST: 'x', FILES_DIR: '/srv/files' }).filesDir).toBe('/srv/files');
});

test('WEB_DIR : dossier de l’interface ; par défaut web/ à côté du code, absent ici', () => {
  expect(loadConfig({ HOST: 'x', WEB_DIR: 'dist/web' }).webDir).toBe(path.resolve('dist/web'));
  // Sous Vitest, le code vient de src/ : pas de dossier web.
  expect(loadConfig({ HOST: 'x' }).webDir).toBeNull();
});
