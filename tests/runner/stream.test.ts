import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseStreamLine, StreamAccumulator } from '../../src/runner/stream.js';

const read = (name: string): string[] =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', name), 'utf8').split('\n');

test('session et texte final extraits', () => {
  const acc = new StreamAccumulator();
  read('stream-success.jsonl').forEach(l => acc.push(l));
  expect(acc.result()).toMatchObject({ isError: false, quotaHit: false });
  expect(acc.result().sessionId).toMatch(/.+/);
  expect(acc.result().finalText).toMatch(/.+/);
});
test('quota détecté', () => {
  const acc = new StreamAccumulator();
  read('stream-quota.jsonl').forEach(l => acc.push(l));
  expect(acc.result()).toMatchObject({ isError: true, quotaHit: true });
});
test('tool_use devient un événement tool', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/a' } }] } });
  expect(parseStreamLine(line)).toEqual([{ kind: 'tool', payload: { name: 'Read', input: { file_path: '/a' } } }]);
});
test('ligne illisible conservée en stderr', () =>
  expect(parseStreamLine('oops')).toEqual([{ kind: 'stderr', payload: { line: 'oops' } }]));

test('flux complet : événements dans l\'ordre, champs inconnus ignorés', () => {
  const acc = new StreamAccumulator();
  const events = read('stream-success.jsonl').flatMap(l => acc.push(l));
  expect(events.map(e => e.kind)).toEqual(['init', 'text', 'tool', 'tool_result', 'text', 'result']);
  expect(events[0].payload).toEqual({ sessionId: 'fixture-1' });
  expect(events[3].payload).toEqual({
    toolUseId: 'toolu_01R',
    isError: false,
    preview: "     1\t# Démo\n     2\t\n     3\tProjet de démonstration pour l'Agent Hub.\n",
  });
  expect(events[5].payload).toEqual({
    isError: false,
    text: "Bonjour ! Le projet est une démonstration pour l'Agent Hub.",
    durationMs: 4821,
  });
  expect(acc.result()).toEqual({
    sessionId: 'fixture-1',
    finalText: "Bonjour ! Le projet est une démonstration pour l'Agent Hub.",
    isError: false,
    quotaHit: false,
  });
});
test('ligne vide ignorée, \\r final retiré', () => {
  expect(parseStreamLine('')).toEqual([]);
  expect(parseStreamLine('  \r')).toEqual([]);
  expect(parseStreamLine('{"type":"system","subtype":"init","session_id":"s"}\r'))
    .toEqual([{ kind: 'init', payload: { sessionId: 's' } }]);
});
test('tool_result en blocs : texte concaténé, 300 caractères, is_error repris', () => {
  const long = 'x'.repeat(400);
  const line = JSON.stringify({ type: 'user', message: { content: [{
    type: 'tool_result', tool_use_id: 't2', is_error: true,
    content: [{ type: 'text', text: 'ab' }, { type: 'text', text: long }],
  }] } });
  expect(parseStreamLine(line)).toEqual([
    { kind: 'tool_result', payload: { toolUseId: 't2', isError: true, preview: ('ab' + long).slice(0, 300) } },
  ]);
});
test('system autre que init et type inconnu deviennent system { raw }', () => {
  const hook = { type: 'system', subtype: 'hook_response', x: 1 };
  const other = { type: 'stream_event', y: 2 };
  expect(parseStreamLine(JSON.stringify(hook))).toEqual([{ kind: 'system', payload: { raw: hook } }]);
  expect(parseStreamLine(JSON.stringify(other))).toEqual([{ kind: 'system', payload: { raw: other } }]);
});
test('résultat avant toute ligne result', () => {
  const acc = new StreamAccumulator();
  acc.push('{"type":"system","subtype":"init","session_id":"s1"}');
  expect(acc.result()).toEqual({ sessionId: 's1', finalText: null, isError: false, quotaHit: false });
  expect(new StreamAccumulator().result()).toEqual({ sessionId: null, finalText: null, isError: false, quotaHit: false });
});
test('erreur sans motif de quota : quotaHit faux', () => {
  const acc = new StreamAccumulator();
  acc.push(JSON.stringify({ type: 'result', is_error: true, result: 'Erreur réseau', duration_ms: 10 }));
  expect(acc.result()).toMatchObject({ isError: true, quotaHit: false, finalText: 'Erreur réseau' });
});

test('session reprise de la ligne result quand l’init manque', () => {
  const acc = new StreamAccumulator();
  acc.push(JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 'fin-1' }));
  expect(acc.result().sessionId).toBe('fin-1');
});
