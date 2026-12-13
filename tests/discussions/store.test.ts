import { expect, test } from 'vitest';
import { discussionId, historyOf, projectSlug, safePath } from '../../src/discussions/store.js';

const ligne = (o: unknown) => JSON.stringify(o);

test('seuls des chemins relatifs sans fichier caché ni dépendance sont acceptés', () => {
  for (const ok of ['cv.pdf', 'src/app/page.tsx', 'Mes documents/lettre é.docx']) expect(safePath(ok), ok).toBe(true);
  for (const non of ['', '../x', 'a/../b', '/etc/passwd', 'C:/x', 'a\\b', '.claude/settings.json', 'a/.mcp.json', '.env', 'node_modules/x/i.js', 'a//b', 'x\0y']) {
    expect(safePath(non), non).toBe(false);
  }
});

test('identifiant et dossier de projet', () => {
  expect(discussionId('cv-audit-et-mise-a-jour')).toBe('disc-cv-audit-et-mise-a-jour');
  expect(discussionId('../x')).toBeNull();
  expect(projectSlug('/var/lib/agent-hub/discussions/disc-cv')).toBe('-var-lib-agent-hub-discussions-disc-cv');
});

test('l’historique garde les messages échangés, sans les consignes, les outils ni les sous-agents', async () => {
  const lignes = [
    ligne({ type: 'user', message: { content: 'Refais mon CV' } }),
    ligne({ type: 'user', isMeta: true, message: { content: 'consigne cachée' } }),
    ligne({ type: 'user', isCompactSummary: true, message: { content: 'résumé' } }),
    ligne({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }),
    ligne({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 'Voici' }] } }),
    ligne({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    ligne({ type: 'user', message: { content: [{ type: 'tool_result', content: 'fichier' }] } }),
    ligne({ type: 'user', message: { content: [{ type: 'text', text: '<system-reminder>\nrappel\n</system-reminder>\nMerci' }] } }),
    ligne({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'sous-agent' }] } }),
    ligne({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    'pas du JSON',
    ligne({ type: 'queue-operation' }),
  ];
  expect(await historyOf(lignes)).toEqual([
    { kind: 'user', text: 'Refais mon CV' },
    { kind: 'text', text: 'Voici' },
    { kind: 'user', text: 'Merci' },
  ]);
});

test('seuls les 200 derniers messages sont repris', async () => {
  const lignes = Array.from({ length: 250 }, (_, i) => ligne({ type: 'user', message: { content: `m${i}` } }));
  const historique = await historyOf(lignes);
  expect(historique).toHaveLength(200);
  expect(historique.at(-1)?.text).toBe('m249');
});
