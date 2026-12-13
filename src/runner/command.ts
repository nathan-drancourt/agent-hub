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

const SYSTEM_CONVERSATION = [
  "Tu poursuis une discussion commencée sur le PC de l'utilisateur, qui te répond maintenant depuis son téléphone.",
  'Tu tournes sur un serveur Linux : les chemins Windows de l’historique n’existent plus, ses fichiers sont dans le dossier courant.',
  "Tu ne peux ni lancer de commande ni aller sur internet. Dis-le quand une demande en a besoin.",
  'Tu ne pousses jamais sur la branche main.',
].join('\n');

export function buildInitialPrompt(sheet: AgentSheet, input: Record<string, string>): string {
  const lignes: string[] = [];
  if (sheet.skills.length > 0) lignes.push(`Utilise les skills : ${sheet.skills.join(', ')}.`);
  for (const entree of sheet.entrees) {
    if (Object.hasOwn(input, entree.cle)) lignes.push(`${entree.libelle} : ${input[entree.cle]}`);
  }
  return lignes.join('\n');
}

/** Refus ajoutés à toutes les fiches : secrets du serveur, configuration partagée de Claude et sous-agents. */
const GLOBAL_DENY = [
  'Read(//proc/**)',
  'Read(//etc/agent-hub/**)',
  'Read(~/.ssh/**)',
  'Read(~/.claude.json)',
  'Read(~/.claude/.credentials*)',
  'Read(//dev/**)',
  'Read(//srv/work/**)',
  'Read(//var/lib/agent-hub/hub.db*)',
  'Edit(~/.claude/skills/**)',
  'Edit(~/.claude/CLAUDE.md)',
  'Edit(~/.claude/settings.json)',
  'Agent',
  'Task',
  'WebFetch',
  'WebSearch',
  'Monitor',
  'PowerShell',
  'Workflow',
  'Artifact',
];

/** Seuls outils chargés : un `allowed-tools` de skill ne peut pas en pré-approuver un autre (Monitor lance aussi un shell). */
const TOOLS = 'Read,Glob,Grep,Skill,Write,Edit,Bash';

/** Aucun serveur MCP : ni ceux de la configuration utilisateur ni ceux d'un projet. */
const NO_MCP = ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'];

/** `Skill` nu autoriserait n'importe quel skill synchronisé : il devient un `Skill(<nom>)` par skill de la fiche. */
const allowRules = (sheet: AgentSheet): string[] =>
  sheet.permissions.allow.flatMap((rule) => (rule === 'Skill' ? sheet.skills.map((s) => `Skill(${s})`) : [rule]));

// Le prompt n'est jamais un argument : le Runner l'écrit sur l'entrée standard de claude,
// sinon un texte commençant par « - » serait lu comme une option.
export function buildClaudeArgs(sheet: AgentSheet, resumeSessionId: string | null): string[] {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    // Toujours explicite : un settings.json de l'utilisateur ne doit pas élargir le mode.
    '--permission-mode', 'default',
    '--tools', TOOLS,
    '--append-system-prompt', sheet.conversation ? SYSTEM_CONVERSATION : SYSTEM_APPEND,
    '--allowedTools', allowRules(sheet).join(','),
  ];
  args.push('--disallowedTools', [...new Set([...sheet.permissions.deny, ...GLOBAL_DENY])].join(','));
  args.push(...NO_MCP);
  // Le dossier d'une discussion vient de l'extérieur : aucun réglage ni hook n'y est lu.
  if (sheet.conversation) args.push('--setting-sources', 'user');
  // Hooks pour toutes les fiches : PreToolUse verrouille Bash, l'écriture et Skill ; PermissionRequest
  // accorde seulement l'écriture dans `ecriture` et les scripts listés (dossiers .claude protégés en -p).
  args.push('--settings', permissionSettings());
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
