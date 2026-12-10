import { expect, test } from 'vitest';
import { loadConfig } from '../src/config.js';

test('valeurs par défaut', () => {
  const c = loadConfig({ HOST: '100.64.0.5' });
  expect(c).toMatchObject({ port: 8787, maxConcurrent: 1, quotaRetryMinutes: 30, ntfyUrl: null });
});
test('HOST obligatoire', () => expect(() => loadConfig({})).toThrow(/HOST/));
test('MAX_CONCURRENT > 2 refusé', () =>
  expect(() => loadConfig({ HOST: 'x', MAX_CONCURRENT: '3' })).toThrow(/MAX_CONCURRENT/));
test('PORT 0 accepté (port choisi par le système)', () =>
  expect(loadConfig({ HOST: 'x', PORT: '0' }).port).toBe(0));
test('PORT hors plage refusé', () =>
  expect(() => loadConfig({ HOST: 'x', PORT: '65536' })).toThrow(/PORT/));
