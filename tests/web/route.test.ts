import { expect, test } from 'vitest';
import { parseRoute } from '../../web/src/route.js';

test('routes connues', () => {
  expect(parseRoute('#/')).toEqual({ page: 'home' });
  expect(parseRoute('#/run/abc')).toEqual({ page: 'run', id: 'abc' });
  expect(parseRoute('#/agent/fake')).toEqual({ page: 'agent', id: 'fake' });
  expect(parseRoute('#/lancer?agent=fake')).toEqual({ page: 'launch', agent: 'fake' });
  expect(parseRoute('#/lancer')).toEqual({ page: 'launch', agent: null });
  expect(parseRoute('#/nouvel-agent')).toEqual({ page: 'edit', id: null });
  expect(parseRoute('#/modifier/perso-veille')).toEqual({ page: 'edit', id: 'perso-veille' });
});

test('hash vide, inconnu ou mal formé : accueil', () => {
  for (const hash of ['', '#', '#/inconnu', '#/run', '#/run/', '#/run/a/b', '#/agent/%E0']) {
    expect(parseRoute(hash)).toEqual({ page: 'home' });
  }
});
