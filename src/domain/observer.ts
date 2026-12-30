import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { ApplicationError } from '../application/errors.ts';
import { SuggestDetourSchema } from './detour.ts';
import { FINISH_PROMPT } from './reports.ts';
import { describeSchemaErrors } from './validation.ts';

export const SessionObservationSchema = Type.Object({
  action: Type.Union([Type.Literal('none'), Type.Literal('steer_only'), Type.Literal('trigger_detour')], {
    description: '观察结果：无需干预、只引导下一轮，或建议偏航补先修。',
  }),
  recurringGaps: Type.Array(Type.String(), { maxItems: 5, description: '反复暴露的同一基础缺口或相关卡点。' }),
  teachingAntiPatterns: Type.Array(Type.String(), { maxItems: 4, description: '从对话中观察到的教学问题。' }),
  nextTurnSteering: Type.String({ maxLength: 140, description: '给导师下一轮的一条结构指令，无需引导时填空字符串。' }),
  detourDiagnosis: Type.Optional({ ...SuggestDetourSchema, description: '建议偏航时提交的完整先修诊断。' }),
  rationale: Type.String({ minLength: 1, maxLength: 300, pattern: '\\S', description: '结合对话证据简述为何采取该处理。' }),
}, { additionalProperties: false });

export type SessionObservation = Static<typeof SessionObservationSchema>;

export function validateSessionObservation(input: unknown): SessionObservation {
  if (!Check(SessionObservationSchema, input)) {
    throw new ApplicationError('INVALID_INPUT', '会话观察格式错误：' + describeSchemaErrors(SessionObservationSchema, input));
  }
  if (input.action === 'trigger_detour' && !input.detourDiagnosis) {
    throw new ApplicationError('INVALID_INPUT', '建议偏航时必须提供完整的先修诊断。');
  }
  if (input.action === 'steer_only' && !input.nextTurnSteering.trim()) {
    throw new ApplicationError('INVALID_INPUT', '只引导下一轮时必须提供非空指令。');
  }
  return input.action === 'none' ? { ...input, nextTurnSteering: '' } : input;
}

export interface SessionObservationHistoryEntry {
  turn: number;
  action: SessionObservation['action'];
  rationale: string;
  steering?: string;
  recurringGaps?: string[];
  observedAt: string;
}

export interface SessionObserverState {
  sessionId: string;
  courseId: string;
  lastObservedTurn: number;
  pendingSteering?: string;
  lastAction?: SessionObservation['action'];
  lastRationale?: string;
  history?: SessionObservationHistoryEntry[];
  updatedAt: string;
}

export function shouldRunShadowObserver(input: {
  turnCount: number;
  lastObservedTurn: number;
  lastTurnWasSkip: boolean;
  isClosedOrFinalized: boolean;
}): boolean {
  const { turnCount, lastObservedTurn, lastTurnWasSkip, isClosedOrFinalized } = input;
  if (isClosedOrFinalized || turnCount < 3) return false;
  if (lastTurnWasSkip) return turnCount - lastObservedTurn >= 2;
  return turnCount >= 5 && (lastObservedTurn === 0 || turnCount - lastObservedTurn >= 5);
}

export function sliceSessionWindow(
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; text: string }>,
  windowTurns = 10,
) {
  const turns: Array<{ user: string; replies: string[] }> = [];
  let current: (typeof turns)[number] | undefined;
  for (const message of messages) {
    if (message.role === 'user') {
      current = message.text === FINISH_PROMPT ? undefined : { user: message.text, replies: [] };
      if (current) turns.push(current);
    } else if (current) {
      current.replies.push(message.text);
    }
  }
  const start = Math.max(0, turns.length - Math.max(0, Math.trunc(windowTurns)));
  const window = turns.slice(start);
  let assistantChars = 0;
  const transcript = window.map(({ user, replies }, offset) => {
    const assistant = replies.join('\n');
    const characters = Array.from(assistant);
    assistantChars += characters.length;
    const excerpt = characters.length > 380
      ? characters.slice(0, 200).join('') + '\n…\n' + characters.slice(-150).join('') : assistant;
    return `[第${start + offset + 1}轮]\n学生：` + Array.from(user).slice(0, 400).join('') + (excerpt ? '\n导师：' + excerpt : '');
  }).join('\n\n');
  return {
    totalTurns: turns.length,
    windowCount: window.length,
    avgAssistantChars: window.length ? assistantChars / window.length : 0,
    transcript,
  };
}
