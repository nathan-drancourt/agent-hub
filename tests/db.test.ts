import { expect, test } from 'vitest';
import { openDb } from '../src/db.js';

test('openDb crée les tables', () => {
  const db = openDb(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: any) => r.name);
  expect(names).toEqual(expect.arrayContaining(['runs', 'events']));
});
