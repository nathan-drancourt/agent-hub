import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loadSheets, parseSheet } from '../../src/agents/sheet.js';
import { testSheets } from '../fiches.js';

const fiche = (dossier: string, livrable = 'texte') =>
  `nom: X\ncouleur: "#0a66c2"\nskills: [lk-post]\ndossier: ${dossier}\nentrees: []\nlivrable: ${livrable}\npermissions: { allow: [Read] }`;

test('valeurs par défaut appliquées', () => {
  const s = parseSheet('x', 'nom: X\ncouleur: "#0a66c2"\nskills: [lk-post]\ndossier: /tmp\nentrees: []\nlivrable: texte\npermissions: { allow: [Read] }');
  expect(s).toMatchObject({ id: 'x', delaiMaxMinutes: 30, planification: null, permissions: { deny: [] } });
});
test('livrable inconnu refusé', () => expect(() => parseSheet('x', fiche('/tmp', 'video'))).toThrow());
test('~ en tête de dossier remplacé par le dossier personnel', () =>
  expect(parseSheet('x', fiche('~/.claude/linkedin')).dossier).toBe(path.join(os.homedir(), '.claude/linkedin')));
// `agents/` est déployé tel quel en production : aucune fiche d'essai ne doit s'y trouver.
test('le dossier agents/ du dépôt se charge, sans la fiche factice', () =>
  expect([...loadSheets('agents').keys()]).toEqual(['cv-audit', 'linkedin-post']));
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

test('sans ecriture ni scripts : champs nuls ou vides', () =>
  expect(parseSheet('x', fiche('/tmp'))).toMatchObject({ ecriture: null, scripts: [] }));
test('ecriture et scripts développés depuis ~', () => {
  const s = parseSheet('x', `${fiche('/tmp')}\necriture: ~/.claude/linkedin\nscripts: [~/.claude/skills/lk-humain/format.mjs, /opt/s.mjs]`);
  expect(s.ecriture).toBe(path.join(os.homedir(), '.claude/linkedin'));
  expect(s.scripts).toEqual([path.join(os.homedir(), '.claude/skills/lk-humain/format.mjs'), path.resolve('/opt/s.mjs')]);
});
test('scripts sans ecriture refusé', () =>
  expect(() => parseSheet('x', `${fiche('/tmp')}\nscripts: [/opt/s.mjs]`)).toThrow(/ecriture/));
test.each([['ecriture: relatif'], ['ecriture: /tmp\nscripts: [relatif.mjs]'], ['ecriture: ""']])(
  'chemin relatif ou vide refusé : %s',
  (ajout) => expect(() => parseSheet('x', `${fiche('/tmp')}\n${ajout}`)).toThrow(),
);
test('fiches du dépôt : dossier d’écriture, scripts, Write et Edit laissés au hook', () => {
  const fiches = loadSheets('agents');
  const skills = path.join(os.homedir(), '.claude', 'skills');
  expect(fiches.get('linkedin-post')).toMatchObject({
    ecriture: path.join(os.homedir(), '.claude', 'linkedin'),
    scripts: [
      path.join(skills, 'lk-humain', 'humaniser.mjs'),
      path.join(skills, 'lk-humain', 'detecter.mjs'),
      path.join(skills, 'lk-humain', 'format.mjs'),
      path.join(skills, 'lk-plan', 'creneau.mjs'),
    ],
  });
  expect(fiches.get('cv-audit')).toMatchObject({ ecriture: path.join(os.homedir(), '.claude', 'cv'), scripts: [] });
  expect(testSheets().get('fake')).toMatchObject({ ecriture: null, scripts: [] });
  for (const id of ['linkedin-post', 'cv-audit']) {
    expect(fiches.get(id)!.permissions.allow).not.toContain('Write');
    expect(fiches.get(id)!.permissions.allow).not.toContain('Edit');
  }
});
test.each([
  ['racine', '/'],
  ['dossier personnel', '~'],
  ['dossier personnel avec /', '~/'],
  ['dossier .claude', '~/.claude'],
  ['segment skills', '~/.claude/skills/lk-post'],
  ['segment skills plus haut', '/srv/skills/x'],
])('ecriture refusée : %s', (_nom, valeur) =>
  expect(() => parseSheet('x', `${fiche('/tmp')}\necriture: "${valeur}"`)).toThrow(/ecriture/));
