import { EventEmitter } from 'node:events';

export type HubEvent = {
  kind: 'init' | 'text' | 'tool' | 'tool_result' | 'result' | 'stderr' | 'system' | 'user';
  payload: Record<string, unknown>;
};

/** Bus interne : émet 'run' (Run) et 'event' ({ runId, id, ts } & HubEvent). */
export class Bus extends EventEmitter {}
