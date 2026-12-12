import type { HubEvent } from '../bus.js';

/** Bilan d'un tour de `claude -p --output-format stream-json --verbose`. */
export type StreamResult = {
  sessionId: string | null;
  finalText: string | null;
  isError: boolean;
  quotaHit: boolean;
};

const QUOTA_PATTERN = /usage limit|rate limit|limit reached|5-hour limit/i;
const PREVIEW_LENGTH = 300;

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const contentBlocks = (obj: Json): Json[] => {
  const message = obj.message;
  if (!isObject(message) || !Array.isArray(message.content)) return [];
  return message.content.filter(isObject);
};

/** Texte d'un tool_result : chaîne brute ou concaténation des blocs `text`. */
const toolResultText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isObject)
    .filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text as string)
    .join('');
};

/** Traduit une ligne du flux JSON de Claude Code en événements du Hub. */
export function parseStreamLine(line: string): HubEvent[] {
  const trimmed = line.trim();
  if (trimmed === '') return [];
  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return [{ kind: 'stderr', payload: { line: trimmed } }];
  }
  if (!isObject(obj)) return [{ kind: 'stderr', payload: { line: trimmed } }];

  switch (obj.type) {
    case 'system':
      if (obj.subtype === 'init') return [{ kind: 'init', payload: { sessionId: obj.session_id } }];
      break;
    case 'assistant':
      return contentBlocks(obj).flatMap((b): HubEvent[] => {
        if (b.type === 'text') return [{ kind: 'text', payload: { text: b.text } }];
        if (b.type === 'tool_use') return [{ kind: 'tool', payload: { name: b.name, input: b.input } }];
        return [];
      });
    case 'user':
      return contentBlocks(obj)
        .filter(b => b.type === 'tool_result')
        .map((b): HubEvent => ({
          kind: 'tool_result',
          payload: {
            toolUseId: b.tool_use_id,
            isError: b.is_error === true,
            preview: toolResultText(b.content).slice(0, PREVIEW_LENGTH),
          },
        }));
    case 'result':
      return [{
        kind: 'result',
        payload: { isError: obj.is_error === true, text: obj.result, durationMs: obj.duration_ms },
      }];
  }
  return [{ kind: 'system', payload: { raw: obj } }];
}

const sessionIdOf = (line: string): string | null => {
  const { session_id: id } = JSON.parse(line) as { session_id?: unknown };
  return typeof id === 'string' ? id : null;
};

/** Lit le flux ligne à ligne et retient la session et le résultat final. */
export class StreamAccumulator {
  private sessionId: string | null = null;
  private finalText: string | null = null;
  private isError = false;

  push(line: string): HubEvent[] {
    const events = parseStreamLine(line);
    for (const e of events) {
      if (e.kind === 'init' && typeof e.payload.sessionId === 'string') {
        this.sessionId = e.payload.sessionId;
      } else if (e.kind === 'result') {
        // Repli si la ligne d'init manque : la ligne result porte aussi la session.
        this.sessionId ??= sessionIdOf(line);
        this.isError = e.payload.isError === true;
        this.finalText = typeof e.payload.text === 'string' ? e.payload.text : null;
      }
    }
    return events;
  }

  result(): StreamResult {
    return {
      sessionId: this.sessionId,
      finalText: this.finalText,
      isError: this.isError,
      quotaHit: this.isError && this.finalText !== null && QUOTA_PATTERN.test(this.finalText),
    };
  }
}
