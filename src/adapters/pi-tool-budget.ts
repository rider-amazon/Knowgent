import { ApplicationError } from '../application/errors.ts';

const businessTools = new Set(['submit_report', 'review_report', 'propose_route']);

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, normalize(item)]));
  }
  return value;
}

type ToolEvent =
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; result: { content?: readonly unknown[] }; isError: boolean };

export class PiToolBudget {
  private calls = 0;
  private readonly argumentsByCall = new Map<string, string>();
  private readonly repeatedFailures = new Map<string, number>();
  private readonly toolFailures = new Map<string, number>();
  private readonly lastErrors = new Map<string, string>();
  private lastError?: string;
  private stoppedBy?: string;
  requiredSucceeded = false;

  private readonly limit: number;
  private readonly abort: () => Promise<void>;
  private readonly requiredTool?: string;

  constructor(limit: number, abort: () => Promise<void>, requiredTool?: string) {
    this.limit = limit;
    this.abort = abort;
    this.requiredTool = requiredTool;
  }

  observe(event: ToolEvent): void {
    if (this.stoppedBy) return;
    if (event.type === 'tool_execution_start') {
      this.argumentsByCall.set(event.toolCallId, JSON.stringify([event.toolName, normalize(event.args)]));
      if (++this.calls > this.limit) this.stop('Tool call limit exceeded (' + this.limit + ')');
      return;
    }

    const key = this.argumentsByCall.get(event.toolCallId);
    this.argumentsByCall.delete(event.toolCallId);
    if (!event.isError) {
      if (event.toolName === this.requiredTool) this.requiredSucceeded = true;
      return;
    }

    const detail = event.result.content?.flatMap((part) =>
      part && typeof part === 'object' && 'type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string'
        ? [part.text] : []).join(' ').replace(/\s+/g, ' ').trim();
    if (detail && detail !== 'Operation aborted') {
      this.lastError = event.toolName + ': ' + detail.slice(0, 1500);
      this.lastErrors.set(event.toolName, this.lastError);
    }
    const failures = (this.toolFailures.get(event.toolName) ?? 0) + 1;
    this.toolFailures.set(event.toolName, failures);
    const repeated = key ? (this.repeatedFailures.get(key) ?? 0) + 1 : 0;
    if (key) this.repeatedFailures.set(key, repeated);
    if (repeated >= 2 || (businessTools.has(event.toolName) && failures >= 4)) {
      this.stop('Tool failure circuit breaker (' + event.toolName + ')');
    }
  }

  private stop(reason: string): void {
    this.stoppedBy = reason;
    void this.abort().catch(() => {});
  }

  checkStopped(): void {
    if (this.stoppedBy) throw new ApplicationError('RUNTIME_ERROR', this.withDiagnosis(this.stoppedBy));
  }

  checkRequired(fallback?: string): void {
    if (this.requiredTool && !this.requiredSucceeded) {
      throw new ApplicationError('RUNTIME_ERROR', this.withDiagnosis('Required business tool failed',
        this.lastErrors.get(this.requiredTool) ?? this.lastError ?? fallback ?? this.requiredTool + ' was not completed'));
    }
  }

  withDiagnosis(message: string, detail = this.lastError): string {
    return detail ? message + ': ' + detail : message;
  }
}
