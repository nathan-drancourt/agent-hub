import { expect, test } from 'vitest';
import { IllegalTransition, TERMINAL, transition, type RunEvent, type RunState } from '../../src/runs/state.js';

test.each<[RunState, RunEvent, RunState]>([
  ['queued', 'start', 'running'],
  ['running', 'question', 'waiting_user'],
  ['running', 'deliver', 'delivered'],
  ['running', 'fail', 'error'],
  ['running', 'quota', 'quota_paused'],
  ['running', 'requeue', 'queued'],
  ['waiting_user', 'answer', 'queued'],
  ['delivered', 'retouch', 'queued'],
  ['delivered', 'validate', 'validated'],
  ['delivered', 'reject', 'rejected'],
  ['error', 'requeue', 'queued'],
  ['quota_paused', 'requeue', 'queued'],
  ['queued', 'cancel', 'cancelled'],
  ['running', 'cancel', 'cancelled'],
  ['waiting_user', 'cancel', 'cancelled'],
  ['delivered', 'cancel', 'cancelled'],
  ['error', 'cancel', 'cancelled'],
  ['quota_paused', 'cancel', 'cancelled'],
])('%s + %s -> %s', (from, ev, to) => {
  expect(transition(from, ev)).toBe(to);
});

test('réponse refusée hors attente', () => {
  expect(() => transition('running', 'answer')).toThrow(IllegalTransition);
});

test('rien ne sort d\'un état terminal', () => {
  for (const s of TERMINAL) expect(() => transition(s, 'cancel')).toThrow(IllegalTransition);
});

test('TERMINAL contient validated, rejected et cancelled', () => {
  expect([...TERMINAL].sort()).toEqual(['cancelled', 'rejected', 'validated']);
});

test('IllegalTransition porte l\'état et l\'événement et un message en français', () => {
  try {
    transition('running', 'answer');
    expect.unreachable();
  } catch (e) {
    expect(e).toBeInstanceOf(IllegalTransition);
    const err = e as IllegalTransition;
    expect(err.from).toBe('running');
    expect(err.ev).toBe('answer');
    expect(err.message).toBe('Transition interdite : answer depuis running');
  }
});
