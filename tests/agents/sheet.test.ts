import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loadSheets, parseSheet } from '../../src/agents/sheet.js';

const fiche = (dossier: string, livrable = 'texte') =>
  `nom: X\ncouleur: "#0a66c2"\nskills: [lk-post]\ndossier: ${dossier}\nentrees: []\nlivrable: ${livrable}\npermissions: { allow: [Read] }`;

test('valeurs par défaut appliquées', () => {
  const s = parseSheet('x', 'nom: X\ncouleur: "#0a66c2"\nskills: [lk-post]\ndossier: /tmp\nentrees: []\nlivrable: texte\npermissions: { allow: [Read] }');
  expect(s).toMatchObject({ id: 'x', delaiMaxMinutes: 30, planification: null, permissions: { deny: [] } });
});
test('livrable inconnu refusé', () => expect(() => parseSheet('x', fiche('/tmp', 'video'))).toThrow());
test('~ en tête de dossier remplacé par le dossier personnel', () =>
  expect(parseSheet('x', fiche('~/.claude/linkedin')).dossier).toBe(path.join(os.homedir(), '.claude/linkedin')));
test('le dossier agents/ du dépôt se charge', () =>
  expect([...loadSheets('agents').keys()]).toEqual(expect.arrayContaining(['linkedin-post', 'cv-audit', 'fake'])));
test('fichiers non .yaml ignorés, fiche invalide nommée dans l’erreur', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiches-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.yaml'), fiche('/tmp'));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'pas une fiche');
    expect([...loadSheets(dir).keys()]).toEqual(['a']);
    fs.writeFileSync(path.join(dir, 'casse.yaml'), fiche('/tmp', 'video'));
    expect(() => loadSheets(dir)).toThrow(/casse\.yaml/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  ['à la racine', `${fiche('/tmp')}\ndelai_max: 5`, 'delai_max'],
  ['dans permissions', fiche('/tmp').replace('{ allow: [Read] }', '{ allow: [Read], denny: [Bash] }'), 'denny'],
])('clé inconnue %s refusée avec le nom de la fiche', (_ou, texte, cle) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fiches-'));
  try {
    fs.writeFileSync(path.join(dir, 'faute.yaml'), texte);
    expect(() => loadSheets(dir)).toThrow(new RegExp(`faute\\.yaml[\\s\\S]*${cle}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
