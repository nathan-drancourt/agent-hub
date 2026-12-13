import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { deleteCustom, listSkills, loadCustom, saveCustom, type CustomInput } from '../../src/agents/perso.js';

let dir: string;
const saisie: CustomInput = {
  nom: 'Veille Emploi',
  couleur: '#3fb950',
  skills: ['lk-veille'],
  entrees: [{ libelle: 'Sujet', type: 'texte' }, { libelle: 'CV à lire', type: 'fichier' }],
  livrable: 'texte',
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-perso-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('la fiche créée n’a que les droits fixes et son propre dossier', () => {
  const fiche = saveCustom(dir, null, saisie, new Set());
  expect(fiche.id).toBe('perso-veille-emploi');
  expect(fiche.permissions).toEqual({ allow: ['Read', 'Glob', 'Grep', 'Skill'], deny: [] });
  expect(fiche.scripts).toEqual([]);
  expect(fiche.ecriture).toBe(path.join(dir, 'perso-veille-emploi'));
  expect(fiche.dossier).toBe(fiche.ecriture);
  expect(fiche.entrees.map((e) => e.cle)).toEqual(['champ1', 'champ2']);
  expect(loadCustom(dir).get(fiche.id)).toEqual(fiche);
});

test('un nom déjà pris reçoit un autre identifiant, et la modification le garde', () => {
  const premier = saveCustom(dir, null, saisie, new Set());
  const second = saveCustom(dir, null, saisie, new Set([premier.id]));
  expect(second.id).toBe('perso-veille-emploi-2');
  const modifie = saveCustom(dir, premier.id, { ...saisie, nom: 'Autre nom' }, new Set([premier.id, second.id]));
  expect(modifie.id).toBe(premier.id);
  expect(loadCustom(dir).get(premier.id)?.nom).toBe('Autre nom');
});

test('un nom sans lettre latine donne quand même un identifiant', () => {
  expect(saveCustom(dir, null, { ...saisie, nom: '🚀' }, new Set()).id).toBe('perso-agent');
});

test('supprimer retire la fiche mais garde les fichiers produits', () => {
  const { id } = saveCustom(dir, null, saisie, new Set());
  fs.mkdirSync(path.join(dir, id));
  fs.writeFileSync(path.join(dir, id, 'rapport.md'), 'x');
  deleteCustom(dir, id);
  expect(loadCustom(dir).size).toBe(0);
  expect(fs.existsSync(path.join(dir, id, 'rapport.md'))).toBe(true);
});

test('dossier absent : aucune fiche ; fiche abîmée : ignorée et signalée', () => {
  expect(loadCustom(path.join(dir, 'absent')).size).toBe(0);
  saveCustom(dir, null, saisie, new Set());
  fs.writeFileSync(path.join(dir, 'perso-casse.yaml'), 'nom: [');
  fs.writeFileSync(path.join(dir, 'linkedin-post.yaml'), 'nom: usurpation');
  const messages: string[] = [];
  expect([...loadCustom(dir, (m) => messages.push(m)).keys()]).toEqual(['perso-veille-emploi']);
  expect(messages).toEqual(['Fiche d’agent ignorée : perso-casse.yaml']);
});

test('skills : les dossiers qui ont un SKILL.md et un nom utilisable dans une règle', () => {
  for (const nom of ['lk-post', 'cv-audit', 'sans-fiche', 'a,b']) fs.mkdirSync(path.join(dir, 'skills', nom), { recursive: true });
  for (const nom of ['lk-post', 'cv-audit', 'a,b']) fs.writeFileSync(path.join(dir, 'skills', nom, 'SKILL.md'), '#');
  expect(listSkills(dir)).toEqual(['cv-audit', 'lk-post']);
  expect(listSkills(path.join(dir, 'absent'))).toEqual([]);
});
