import { expect, test } from 'vitest';
import type { RunState } from '../../src/runs/state.js';
import { agentRuns, eventLine, excerpt, quotaBanner, requestSummary, roomState, stateLabel, todo } from '../../web/src/derive.js';
import { agent, ev, run } from './fabriques.js';

test('pièce : question > travaille > pret > erreur > pause > file > planifie > repos', () => {
  const fiche = agent('fake', { planification: 'lundi 8 h' });
  const ordre: [RunState, string][] = [
    ['waiting_user', 'question'],
    ['running', 'travaille'],
    ['delivered', 'pret'],
    ['error', 'erreur'],
    ['quota_paused', 'pause'],
    ['queued', 'file'],
  ];
  ordre.forEach(([, attendu], i) => {
    // Tous les états de priorité égale ou inférieure, le plus prioritaire placé en dernier.
    const runs = ordre.slice(i).reverse().map(([state]) => run(state, { state }));
    expect(roomState(fiche, runs)).toBe(attendu);
  });
  expect(roomState(fiche, [])).toBe('planifie');
  expect(roomState(agent('fake'), [])).toBe('repos');
});

test('pièce : les lancements terminés ou d’un autre agent ne comptent pas', () => {
  const runs = [
    run('a', { state: 'validated' }),
    run('b', { state: 'rejected' }),
    run('c', { state: 'cancelled' }),
    run('d', { agentId: 'autre', state: 'running' }),
  ];
  expect(roomState(agent('fake'), runs)).toBe('repos');
});

test('à traiter : questions, puis livrables, puis erreurs, le plus récent d’abord', () => {
  const runs = [
    run('e1', { state: 'error', updatedAt: 90 }),
    run('d1', { state: 'delivered', updatedAt: 10 }),
    run('q1', { state: 'waiting_user', updatedAt: 5 }),
    run('x', { state: 'running', updatedAt: 99 }),
    run('d2', { state: 'delivered', updatedAt: 50 }),
    run('q2', { state: 'waiting_user', updatedAt: 8 }),
  ];
  expect(todo(runs).map((r) => r.id)).toEqual(['q2', 'q1', 'd2', 'd1', 'e1']);
});

test('bannière de quota : heure de reprise la plus proche', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 12, h, m).getTime();
  const runs = [
    run('a', { state: 'quota_paused', resumeAt: at(15, 30) }),
    run('b', { state: 'quota_paused', resumeAt: at(14, 5) }),
  ];
  expect(quotaBanner(runs)).toBe('Abonnement en pause · reprise vers 14:05');
  expect(quotaBanner([run('c', { state: 'quota_paused' })])).toBe('Abonnement en pause');
  expect(quotaBanner([run('d', { state: 'running', resumeAt: at(9, 0) })])).toBeNull();
});

const tool = (name: string, input: Record<string, unknown> = {}) => ev(1, 'tool', { name, input });

test('lignes du fil pour les outils', () => {
  expect(eventLine(tool('Skill', { skill: 'lk-post' }))).toBe('Skill lk-post chargé');
  expect(eventLine(tool('Read', { file_path: '/x/voix.md' }))).toBe('Lecture de voix.md');
  expect(eventLine(tool('Write', { file_path: '/x/post.md' }))).toBe('Écriture de post.md');
  expect(eventLine(tool('Edit', { file_path: 'C:\\x\\cv.md' }))).toBe('Écriture de cv.md');
  expect(eventLine(tool('Bash', { command: 'node /s/format.mjs a' }))).toBe('Script format.mjs');
  expect(eventLine(tool('Bash', { command: 'node "/mon dossier/format.mjs" a' }))).toBe('Script format.mjs');
  expect(eventLine(tool('Bash', { command: 'ls' }))).toBe('Commande');
  expect(eventLine(tool('Glob'))).toBe('Recherche');
  expect(eventLine(tool('Grep'))).toBe('Recherche');
  expect(eventLine(tool('WebFetch'))).toBe('Outil WebFetch');
  expect(eventLine(tool('Read'))).toBe('Outil Read');
});

test('lignes du fil pour le reste', () => {
  expect(eventLine(ev(1, 'tool_result', { isError: true }))).toBe('Refusé ou en échec');
  expect(eventLine(ev(1, 'tool_result', { isError: false }))).toBeNull();
  expect(eventLine(ev(1, 'init', { sessionId: 's' }))).toBe('Démarrage');
  expect(eventLine(ev(1, 'result', { text: 'fin' }))).toBeNull();
  expect(eventLine(ev(1, 'stderr', { line: 'bruit' }))).toBeNull();
  expect(eventLine(ev(1, 'system', { raw: {} }))).toBeNull();
  expect(eventLine(ev(1, 'system', { runnerError: 'boum' }))).toBe('Erreur : boum');
  expect(eventLine(ev(1, 'system', { afterRunError: 'push refusé' }))).toBe('Erreur : push refusé');
});

test('texte de l’agent : première ligne, raccourcie', () => {
  expect(eventLine(ev(1, 'text', { text: '\n  Je prépare trois accroches.\nSuite' }))).toBe('Je prépare trois accroches.');
  expect(eventLine(ev(1, 'text', { text: 'a'.repeat(500) }))).toBe(`${'a'.repeat(119)}…`);
  expect(eventLine(ev(1, 'text', { text: '   ' }))).toBeNull();
});

test('extrait d’une carte : question entre guillemets, erreur, et au plus 200 caractères', () => {
  expect(excerpt(run('q', { state: 'waiting_user', outcomeText: 'Infra ?' }))).toBe('« Infra ? »');
  expect(excerpt(run('d', { state: 'delivered', outcomeText: 'Post' }))).toBe('Post');
  expect(excerpt(run('e', { state: 'error' }))).toBe('Le lancement a échoué');
  const long = excerpt(run('d', { state: 'delivered', outcomeText: 'a'.repeat(5000) }));
  expect(long).toBe(`${'a'.repeat(199)}…`);
  expect(excerpt(run('q', { state: 'waiting_user', outcomeText: 'a'.repeat(5000) }))).toBe(`« ${'a'.repeat(199)}… »`);
});

test('fil : les marqueurs de fin de tour se lisent en clair', () => {
  const ligne = (text: string) => eventLine(ev(1, 'text', { text }));
  expect(ligne('<<LIVRABLE>>\nPost final')).toBe('Livrable rédigé');
  expect(ligne('<<QUESTION>>\nInfra ou support ?')).toBe('Question posée');
  expect(ligne('Je réfléchis\n<<QUESTION>>\nInfra ou support ?')).toBe('Je réfléchis');
});

test('état d’un lancement : en clair, avec la durée du tour en cours', () => {
  const minute = 60_000;
  // La durée part du dernier démarrage : une retouche des jours plus tard repart de zéro.
  const journal = [
    { ...ev(1, 'init'), ts: 0 },
    { ...ev(2, 'init'), ts: 10 * minute },
  ];
  expect(stateLabel(run('r'), journal, 12 * minute + 5_000)).toBe('En cours · 2 min');
  expect(stateLabel(run('r'), journal, 10 * minute + 30_000)).toBe('En cours');
  expect(stateLabel(run('r'), [], 99 * minute)).toBe('En cours');
  expect(stateLabel(run('r', { state: 'cancelled' }), journal, 99 * minute)).toBe('Annulé');
  expect(stateLabel(run('r', { state: 'delivered' }), journal, 99 * minute)).toBe('Livrable prêt');
});

test('historique d’un agent : ses lancements seulement, le plus récent d’abord', () => {
  const runs = [run('a', { createdAt: 1 }), run('autre', { createdAt: 5, agentId: 'x' }), run('b', { createdAt: 3 })];
  expect(agentRuns('fake', runs).map((r) => r.id)).toEqual(['b', 'a']);
});

test('demande : le texte saisi et le seul nom des pièces jointes', () => {
  const fiche = agent('fake', {
    entrees: [
      { cle: 'piece', libelle: 'Pièce', type: 'fichier' },
      { cle: 'format', libelle: 'Format', type: 'choix', options: ['court'] },
      { cle: 'idee', libelle: 'Idée', type: 'texte' },
    ],
  });
  const r = run('r', { input: { piece: '/srv/uploads/123/note.txt', format: 'court', idee: 'Migration Proxmox' } });
  expect(requestSummary(r, fiche)).toEqual({ text: 'Migration Proxmox', files: ['note.txt'] });
  // Sans la fiche (agent retiré), rien n'est deviné : un chemin du serveur pourrait s'afficher.
  expect(requestSummary(r, undefined)).toEqual({ text: '', files: [] });
});
