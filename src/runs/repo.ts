import { randomUUID } from 'node:crypto';
import type { Bus, HubEvent } from '../bus.js';
import type { Database } from '../db.js';
import { transition, type RunEvent, type RunState } from './state.js';

export type Run = {
  id: string;
  agentId: string;
  state: RunState;
  input: Record<string, string>;
  sessionId: string | null;
  pendingPrompt: string | null;
  outcomeText: string | null;
  error: string | null;
  resumeAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type RunPatch = Partial<Pick<Run, 'sessionId' | 'pendingPrompt' | 'outcomeText' | 'error' | 'resumeAt'>>;

type RunRow = {
  id: string;
  agent_id: string;
  state: string;
  input: string;
  session_id: string | null;
  pending_prompt: string | null;
  outcome_text: string | null;
  error: string | null;
  resume_at: number | null;
  created_at: number;
  updated_at: number;
};

type EventRow = { id: number; ts: number; kind: string; payload: string };

const PATCH_COLUMNS: Record<keyof RunPatch, string> = {
  sessionId: 'session_id',
  pendingPrompt: 'pending_prompt',
  outcomeText: 'outcome_text',
  error: 'error',
  resumeAt: 'resume_at',
};

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    agentId: row.agent_id,
    state: row.state as RunState,
    input: JSON.parse(row.input) as Record<string, string>,
    sessionId: row.session_id,
    pendingPrompt: row.pending_prompt,
    outcomeText: row.outcome_text,
    error: row.error,
    resumeAt: row.resume_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class RunRepo {
  constructor(
    private readonly db: Database,
    private readonly bus: Bus,
    private readonly now: () => number,
  ) {}

  create(agentId: string, input: Record<string, string>, initialPrompt: string): Run {
    const ts = this.now();
    const run: Run = {
      id: randomUUID(),
      agentId,
      state: 'queued',
      input,
      sessionId: null,
      pendingPrompt: initialPrompt,
      outcomeText: null,
      error: null,
      resumeAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.db
      .prepare(
        `INSERT INTO runs (id, agent_id, state, input, session_id, pending_prompt, outcome_text, error, resume_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(run.id, agentId, run.state, JSON.stringify(input), initialPrompt, ts, ts);
    this.bus.emit('run', run);
    return run;
  }

  get(id: string): Run | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  list(filter?: { states?: RunState[] }): Run[] {
    const states = filter?.states;
    let sql = 'SELECT * FROM runs';
    if (states) {
      if (states.length === 0) return [];
      sql += ` WHERE state IN (${states.map(() => '?').join(', ')})`;
    }
    sql += ' ORDER BY created_at DESC, rowid DESC';
    const rows = this.db.prepare(sql).all(...(states ?? [])) as RunRow[];
    return rows.map(toRun);
  }

  apply(id: string, ev: RunEvent, patch: RunPatch = {}): Run {
    const run = this.db.transaction((): Run => {
      const current = this.get(id);
      if (!current) throw new Error(`Lancement introuvable : ${id}`);
      const state = transition(current.state, ev);
      const sets = ['state = ?', 'updated_at = ?'];
      const values: unknown[] = [state, this.now()];
      for (const key of Object.keys(PATCH_COLUMNS) as (keyof RunPatch)[]) {
        if (patch[key] === undefined) continue;
        sets.push(`${PATCH_COLUMNS[key]} = ?`);
        values.push(patch[key]);
      }
      this.db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      return this.get(id)!;
    })();
    this.bus.emit('run', run);
    return run;
  }

  /** Enregistre la session de claude sans changer l'état, pour pouvoir reprendre un tour interrompu. */
  setSession(id: string, sessionId: string): void {
    this.db.prepare('UPDATE runs SET session_id = ?, updated_at = ? WHERE id = ?').run(sessionId, this.now(), id);
    const run = this.get(id);
    if (run) this.bus.emit('run', run);
  }

  appendEvent(runId: string, e: HubEvent): number {
    const ts = this.now();
    const info = this.db
      .prepare('INSERT INTO events (run_id, ts, kind, payload) VALUES (?, ?, ?, ?)')
      .run(runId, ts, e.kind, JSON.stringify(e.payload));
    const id = Number(info.lastInsertRowid);
    this.bus.emit('event', { runId, id, ts, kind: e.kind, payload: e.payload });
    return id;
  }

  events(runId: string, afterId = 0): (HubEvent & { id: number; ts: number })[] {
    const rows = this.db
      .prepare('SELECT id, ts, kind, payload FROM events WHERE run_id = ? AND id > ? ORDER BY id')
      .all(runId, afterId) as EventRow[];
    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      kind: r.kind as HubEvent['kind'],
      payload: JSON.parse(r.payload) as Record<string, unknown>,
    }));
  }
}
