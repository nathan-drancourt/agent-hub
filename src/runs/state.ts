export type RunState =
  | 'queued'
  | 'running'
  | 'waiting_user'
  | 'delivered'
  | 'validated'
  | 'rejected'
  | 'error'
  | 'quota_paused'
  | 'cancelled';

export type RunEvent =
  | 'start'
  | 'question'
  | 'deliver'
  | 'answer'
  | 'retouch'
  | 'validate'
  | 'reject'
  | 'fail'
  | 'quota'
  | 'requeue'
  | 'cancel'
  | 'reopen';

export const TERMINAL: ReadonlySet<RunState> = new Set<RunState>(['validated', 'rejected', 'cancelled']);

const TABLE: Record<RunState, Partial<Record<RunEvent, RunState>>> = {
  queued: { start: 'running', cancel: 'cancelled' },
  running: {
    question: 'waiting_user',
    deliver: 'delivered',
    fail: 'error',
    quota: 'quota_paused',
    requeue: 'queued',
    cancel: 'cancelled',
  },
  waiting_user: { answer: 'queued', cancel: 'cancelled' },
  delivered: { retouch: 'queued', validate: 'validated', reject: 'rejected', cancel: 'cancelled' },
  validated: {},
  rejected: {},
  error: { requeue: 'queued', cancel: 'cancelled' },
  quota_paused: { requeue: 'queued', cancel: 'cancelled' },
  // Seulement pour une discussion : arrêter une réponse ne la ferme pas.
  cancelled: { reopen: 'delivered' },
};

export class IllegalTransition extends Error {
  readonly from: RunState;
  readonly ev: RunEvent;

  constructor(from: RunState, ev: RunEvent) {
    super(`Transition interdite : ${ev} depuis ${from}`);
    this.name = 'IllegalTransition';
    this.from = from;
    this.ev = ev;
  }
}

export function transition(from: RunState, ev: RunEvent): RunState {
  const to = TABLE[from][ev];
  if (to === undefined) throw new IllegalTransition(from, ev);
  return to;
}
