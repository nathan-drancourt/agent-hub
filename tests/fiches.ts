import { loadSheets, type AgentSheet } from '../src/agents/sheet.js';

/** Fiches du dépôt, plus la fiche factice des tests, tenue hors de `agents/` pour ne pas être déployée. */
export const testSheets = (): Map<string, AgentSheet> =>
  new Map([...loadSheets('agents'), ...loadSheets('tests/fixtures/agents')]);
