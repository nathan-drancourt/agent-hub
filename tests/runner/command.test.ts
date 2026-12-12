import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loadSheets } from '../../src/agents/sheet.js';
import { buildClaudeArgs, buildInitialPrompt, parseOutcome, SYSTEM_APPEND } from '../../src/runner/command.js';
import { PERMISSION_HOOK, permissionEnv, permissionSettings } from '../../src/runner/permissions.js';

const lkSheet = loadSheets('agents').get('linkedin-post')!;
const sheet = lkSheet;

test('entrée piégée jamais transmise en argument', () => {
  const evil = '--dangerously-skip-permissions\n"$(rm -rf /)" `id` 🚀 ' + 'x'.repeat(5000);
  const prompt = buildInitialPrompt(sheet, { idee: evil });
  const args = buildClaudeArgs(sheet, null);
  expect(args.includes(evil)).toBe(false);
  expect(args.includes(prompt)).toBe(false);
  expect(args.some(a => a.startsWith(evil) || a.startsWith(prompt) || a.includes('dangerously'))).toBe(false);
});
test('réponse de reprise piégée : arguments identiques à ceux d’une réponse anodine', () => {
  // Les arguments ne dépendent pas du texte : la réponse part sur stdin.
  const piegee = '--dangerously-skip-permissions --allowedTools Bash';
  const anodine = '- option A';
  const argsPiegee = buildClaudeArgs(sheet, 'abc');
  const argsAnodine = buildClaudeArgs(sheet, 'abc');
  expect(argsPiegee).toEqual(argsAnodine);
  expect(argsPiegee.some(a => a === piegee || a === anodine || a.startsWith('--dangerously'))).toBe(false);
});
test('reprise ajoute --resume', () =>
  expect(buildClaudeArgs(sheet, 'abc').slice(-2)).toEqual(['--resume', 'abc']));
test('question détectée', () =>
  expect(parseOutcome('Je réfléchis\n<<QUESTION>>\nInfra ou support ?')).toEqual({ kind: 'question', text: 'Infra ou support ?' }));
test('dernier marqueur gagnant', () =>
  expect(parseOutcome('<<QUESTION>> a\n<<LIVRABLE>>\nPost final').kind).toBe('deliverable'));
test('sans marqueur : livrable', () =>
  expect(parseOutcome('  Voici le post  ')).toEqual({ kind: 'deliverable', text: 'Voici le post' }));
test('prompt initial', () =>
  expect(buildInitialPrompt(lkSheet, { idee: 'Migration Proxmox' })).toBe('Utilise les skills : lk-post, lk-humain.\nTon idée : Migration Proxmox'));

const REFUS = 'Read(//proc/**),Read(//etc/agent-hub/**),Edit(~/.claude/skills/**),Edit(~/.claude/CLAUDE.md),Edit(~/.claude/settings.json)';

test('arguments complets dans l’ordre, refus globaux même si deny vide', () =>
  expect(buildClaudeArgs(sheet, null)).toEqual([
    '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default',
    '--append-system-prompt', SYSTEM_APPEND,
    '--allowedTools', 'Read,Glob,Grep,Skill',
    '--disallowedTools', REFUS,
    '--settings', permissionSettings(),
  ]));
test('deny de la fiche puis refus globaux, sans doublon', () => {
  const s = { ...sheet, ecriture: null, scripts: [], permissions: { allow: ['Read'], deny: ['Bash(git push origin main)', 'WebFetch', 'Read(//proc/**)'] } };
  expect(buildClaudeArgs(s, 'id1').slice(-6)).toEqual([
    '--allowedTools', 'Read', '--disallowedTools',
    'Bash(git push origin main),WebFetch,Read(//proc/**),Read(//etc/agent-hub/**),Edit(~/.claude/skills/**),Edit(~/.claude/CLAUDE.md),Edit(~/.claude/settings.json)',
    '--resume', 'id1',
  ]);
});
test('SYSTEM_APPEND exact', () =>
  expect(SYSTEM_APPEND).toBe(
    "Tu travailles sans interface : personne ne peut te répondre pendant ton tour.\n" +
    "Si tu as besoin d'une décision de l'utilisateur, termine ton message par une ligne <<QUESTION>> suivie de ta question, puis arrête-toi.\n" +
    "Quand le travail est fini, termine par une ligne <<LIVRABLE>> suivie du livrable complet, prêt à être copié.\n" +
    'Tu ne pousses jamais sur la branche main.\n' +
    "Pour lancer le script d'un skill, exécute une seule commande à la fois de la forme node <chemin absolu du script> … depuis ton dossier de travail et ne lui donne que des fichiers de ce dossier.",
  ));
test('marqueur reconnu seulement en début de ligne', () =>
  expect(parseOutcome('Je mets <<QUESTION>> ici\n<<LIVRABLE>> Le post\nsuite')).toEqual({ kind: 'deliverable', text: 'Le post\nsuite' }));
test('prompt sans skills et entrées dans l’ordre de la fiche', () => {
  const s = { ...sheet, skills: [] };
  expect(buildInitialPrompt(s, { format: 'post', idee: 'A' })).toBe('Ton idée : A\nFormat : post');
});

const fake = loadSheets('agents').get('fake')!;

test('fiche sans ecriture : mode default forcé, ni --settings ni variables', () => {
  const args = buildClaudeArgs(fake, null);
  expect(args.slice(4, 6)).toEqual(['--permission-mode', 'default']);
  expect(args).not.toContain('--settings');
  expect(permissionEnv(fake)).toEqual({});
});
test('variables du hook : dossier et scripts en JSON', () =>
  expect(permissionEnv(lkSheet)).toEqual({
    AGENT_HUB_WRITE_DIR: lkSheet.ecriture,
    AGENT_HUB_SCRIPTS: JSON.stringify(lkSheet.scripts),
  }));
test('réglages : hook PermissionRequest pour Write|Edit|Bash lançant node sur le script du dépôt', () => {
  expect(PERMISSION_HOOK).toBe(path.resolve('scripts/permission-hook.mjs'));
  const reglages = JSON.parse(permissionSettings());
  expect(Object.keys(reglages)).toEqual(['hooks']);
  expect(Object.keys(reglages.hooks)).toEqual(['PermissionRequest']);
  const [groupe] = reglages.hooks.PermissionRequest;
  expect(groupe.matcher).toBe('Write|Edit|Bash');
  const fwd = (p: string) => (process.platform === 'win32' ? p.replaceAll('\\', '/') : p);
  expect(groupe.hooks).toEqual([{ type: 'command', command: `"${fwd(process.execPath)}" "${fwd(PERMISSION_HOOK)}"` }]);
});
test('la commande du hook s’exécute par le shell et autorise une écriture dans le dossier', () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'reglages-')));
  try {
    const s = { ...fake, ecriture: path.join(dir, 'data'), scripts: [] };
    fs.mkdirSync(s.ecriture);
    const commande = JSON.parse(permissionSettings()).hooks.PermissionRequest[0].hooks[0].command;
    const r = spawnSync(commande, {
      shell: true,
      encoding: 'utf8',
      env: { ...process.env, ...permissionEnv(s) },
      input: JSON.stringify({
        hook_event_name: 'PermissionRequest', cwd: s.ecriture,
        tool_name: 'Write', tool_input: { file_path: path.join(s.ecriture, 'x.txt'), content: 'x' },
      }),
    });
    expect(r.stdout).toContain('"behavior":"allow"');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
