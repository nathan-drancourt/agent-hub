import { fileURLToPath } from 'node:url';
import type { AgentSheet } from '../agents/sheet.js';

/** Hook livré avec le dépôt ; même profondeur depuis src/runner et dist/runner. */
export const PERMISSION_HOOK = fileURLToPath(new URL('../../scripts/permission-hook.mjs', import.meta.url));

/** Chemin entre guillemets doubles, lisible par sh comme par cmd (barres obliques sous Windows). */
function citer(chemin: string): string {
  const p = process.platform === 'win32' ? chemin.replaceAll('\\', '/') : chemin;
  if (/["$`\\\r\n]/.test(p)) throw new Error(`Chemin impossible à citer pour le hook de permission : ${chemin}`);
  return `"${p}"`;
}

/**
 * Réglages passés par `--settings` à toutes les fiches. PreToolUse refuse tout appel d'outil sensible
 * que la règle du hook ne permet pas, même pré-approuvé (allowed-tools d'un skill par exemple) ;
 * PermissionRequest accorde les appels permis que la protection des dossiers .claude refuserait.
 * Les commandes « ! » exécutées au chargement d'un skill sont coupées.
 */
export function permissionSettings(): string {
  const hooks = [{ type: 'command', command: `${citer(process.execPath)} ${citer(PERMISSION_HOOK)}` }];
  return JSON.stringify({
    disableSkillShellExecution: true,
    hooks: {
      PreToolUse: [{ matcher: 'Bash|Monitor|PowerShell|Write|Edit|MultiEdit|NotebookEdit|Skill', hooks }],
      PermissionRequest: [{ matcher: 'Write|Edit|Bash', hooks }],
    },
  });
}

/** Configuration du hook pour l'environnement de claude : dossier d'écriture et scripts seulement si la fiche en a. */
export function permissionEnv(sheet: AgentSheet): Record<string, string> {
  const env: Record<string, string> = { AGENT_HUB_SKILLS: JSON.stringify(sheet.skills) };
  if (sheet.ecriture === null) return env;
  return { ...env, AGENT_HUB_WRITE_DIR: sheet.ecriture, AGENT_HUB_SCRIPTS: JSON.stringify(sheet.scripts) };
}
