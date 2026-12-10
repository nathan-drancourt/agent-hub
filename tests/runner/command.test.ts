import { expect, test } from 'vitest';
import { loadSheets } from '../../src/agents/sheet.js';
import { buildClaudeArgs, buildInitialPrompt, parseOutcome, SYSTEM_APPEND } from '../../src/runner/command.js';

const lkSheet = loadSheets('agents').get('linkedin-post')!;
const sheet = lkSheet;

test('entrée piégée transmise comme un seul argument', () => {
  const evil = 'Ligne 1\n"$(rm -rf /)" `id` 🚀 ' + 'x'.repeat(5000);
  const args = buildClaudeArgs(sheet, evil, null);
  expect(args[1]).toBe(evil);
  expect(args.filter(a => a === evil)).toHaveLength(1);
});
test('reprise ajoute --resume', () =>
  expect(buildClaudeArgs(sheet, 'p', 'abc').slice(-2)).toEqual(['--resume', 'abc']));
test('question détectée', () =>
  expect(parseOutcome('Je réfléchis\n<<QUESTION>>\nInfra ou support ?')).toEqual({ kind: 'question', text: 'Infra ou support ?' }));
test('dernier marqueur gagnant', () =>
  expect(parseOutcome('<<QUESTION>> a\n<<LIVRABLE>>\nPost final').kind).toBe('deliverable'));
test('sans marqueur : livrable', () =>
  expect(parseOutcome('  Voici le post  ')).toEqual({ kind: 'deliverable', text: 'Voici le post' }));
test('prompt initial', () =>
  expect(buildInitialPrompt(lkSheet, { idee: 'Migration Proxmox' })).toBe('Utilise les skills : lk-post, lk-humain.\nTon idée : Migration Proxmox'));

test('arguments complets dans l’ordre, sans --disallowedTools si deny vide', () =>
  expect(buildClaudeArgs(sheet, 'p', null)).toEqual([
    '-p', 'p', '--output-format', 'stream-json', '--verbose',
    '--append-system-prompt', SYSTEM_APPEND,
    '--allowedTools', 'Read,Write,Edit,Glob,Grep,Skill',
  ]));
test('--disallowedTools ajouté quand deny est renseigné', () => {
  const s = { ...sheet, permissions: { allow: ['Read'], deny: ['Bash(git push origin main)', 'WebFetch'] } };
  expect(buildClaudeArgs(s, 'p', 'id1').slice(-6)).toEqual([
    '--allowedTools', 'Read', '--disallowedTools', 'Bash(git push origin main),WebFetch', '--resume', 'id1',
  ]);
});
test('SYSTEM_APPEND exact', () =>
  expect(SYSTEM_APPEND).toBe(
    "Tu travailles sans interface : personne ne peut te répondre pendant ton tour.\n" +
    "Si tu as besoin d'une décision de l'utilisateur, termine ton message par une ligne <<QUESTION>> suivie de ta question, puis arrête-toi.\n" +
    "Quand le travail est fini, termine par une ligne <<LIVRABLE>> suivie du livrable complet, prêt à être copié.\n" +
    'Tu ne pousses jamais sur la branche main.',
  ));
test('marqueur reconnu seulement en début de ligne', () =>
  expect(parseOutcome('Je mets <<QUESTION>> ici\n<<LIVRABLE>> Le post\nsuite')).toEqual({ kind: 'deliverable', text: 'Le post\nsuite' }));
test('prompt sans skills et entrées dans l’ordre de la fiche', () => {
  const s = { ...sheet, skills: [] };
  expect(buildInitialPrompt(s, { format: 'post', idee: 'A' })).toBe('Ton idée : A\nFormat : post');
});
