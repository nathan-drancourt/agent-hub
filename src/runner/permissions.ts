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

/** Réglages passés par `--settings` : le hook décide des demandes Write, Edit et Bash. */
export function permissionSettings(): string {
  return JSON.stringify({
    hooks: {
      PermissionRequest: [
        {
          matcher: 'Write|Edit|Bash',
          hooks: [{ type: 'command', command: `${citer(process.execPath)} ${citer(PERMISSION_HOOK)}` }],
        },
      ],
    },
  });
}

/** Configuration du hook, ajoutée à l'environnement de claude seulement si la fiche a un dossier d'écriture. */
export function permissionEnv(sheet: AgentSheet): Record<string, string> {
  if (sheet.ecriture === null) return {};
  return { AGENT_HUB_WRITE_DIR: sheet.ecriture, AGENT_HUB_SCRIPTS: JSON.stringify(sheet.scripts) };
}
