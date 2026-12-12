import type { AgentSheet } from '../agents/sheet.js';
import { permissionSettings } from './permissions.js';

export type Outcome = { kind: 'question' | 'deliverable'; text: string };

export const SYSTEM_APPEND = [
  'Tu travailles sans interface : personne ne peut te répondre pendant ton tour.',
  "Si tu as besoin d'une décision de l'utilisateur, termine ton message par une ligne <<QUESTION>> suivie de ta question, puis arrête-toi.",
  'Quand le travail est fini, termine par une ligne <<LIVRABLE>> suivie du livrable complet, prêt à être copié.',
  'Tu ne pousses jamais sur la branche main.',
  "Pour lancer le script d'un skill, exécute une seule commande à la fois de la forme node <chemin absolu du script> … depuis ton dossier de travail et ne lui donne que des fichiers de ce dossier.",
].join('\n');

export function buildInitialPrompt(sheet: AgentSheet, input: Record<string, string>): string {
  const lignes: string[] = [];
  if (sheet.skills.length > 0) lignes.push(`Utilise les skills : ${sheet.skills.join(', ')}.`);
  for (const entree of sheet.entrees) {
    if (Object.hasOwn(input, entree.cle)) lignes.push(`${entree.libelle} : ${input[entree.cle]}`);
  }
  return lignes.join('\n');
}

/** Refus ajoutés à toutes les fiches : secrets du serveur et configuration partagée de Claude. */
const GLOBAL_DENY = [
  'Read(//proc/**)',
  'Read(//etc/agent-hub/**)',
  'Edit(~/.claude/skills/**)',
  'Edit(~/.claude/CLAUDE.md)',
  'Edit(~/.claude/settings.json)',
];

// Le prompt n'est jamais un argument : le Runner l'écrit sur l'entrée standard de claude,
// sinon un texte commençant par « - » serait lu comme une option.
export function buildClaudeArgs(sheet: AgentSheet, resumeSessionId: string | null): string[] {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    // Toujours explicite : un settings.json de l'utilisateur ne doit pas élargir le mode.
    '--permission-mode', 'default',
    '--append-system-prompt', SYSTEM_APPEND,
    '--allowedTools', sheet.permissions.allow.join(','),
  ];
  args.push('--disallowedTools', [...new Set([...sheet.permissions.deny, ...GLOBAL_DENY])].join(','));
  // Les dossiers .claude sont protégés en mode -p : le hook seul autorise l'écriture dans `ecriture`.
  if (sheet.ecriture !== null) args.push('--settings', permissionSettings());
  if (resumeSessionId !== null) args.push('--resume', resumeSessionId);
  return args;
}

const MARQUEUR = /^<<(QUESTION|LIVRABLE)>>/gm;

export function parseOutcome(finalText: string): Outcome {
  const dernier = [...finalText.matchAll(MARQUEUR)].at(-1);
  if (dernier === undefined) return { kind: 'deliverable', text: finalText.trim() };
  return {
    kind: dernier[1] === 'QUESTION' ? 'question' : 'deliverable',
    text: finalText.slice(dernier.index + dernier[0].length).trim(),
  };
}
