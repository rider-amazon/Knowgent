import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { TeachingActionSchema, type TeachingAction } from '../domain/concepts.ts';

export const TEACHING_ACTIONS: readonly TeachingAction[] = ['direct_rule', 'trace_state', 'counterexample', 'contrast'];
const nullableId = Type.Union([Type.String({ minLength: 1 }), Type.Null()]);
export const PedagogyEvalSchema = Type.Object({
  student: Type.Union([Type.Literal('opening'), Type.Literal('wrong_new'), Type.Literal('regressed_solid'), Type.Literal('partial'), Type.Literal('mastered')]),
  off_topic: Type.Boolean(), concept: nullableId, regressed_concept: nullableId,
  last_action_ok: Type.Union([Type.Boolean(), Type.Null()]), this_action: TeachingActionSchema,
}, { additionalProperties: false });
export type PedagogyEval = Static<typeof PedagogyEvalSchema>;

/** Display sanitization never depends on successful JSON parsing. */
export function stripPedagogyEval(text: string): string {
  if (!text.startsWith('<eval>')) return text;
  const newline = text.indexOf('\n');
  const close = text.indexOf('</eval>');
  if (close >= 0 && (newline < 0 || close < newline)) return text.slice(close + 7).replace(/^\r?\n/, '');
  return newline < 0 ? '' : text.slice(newline + 1);
}
export function parsePedagogyEval(text: string): PedagogyEval | undefined {
  if (!text.startsWith('<eval>')) return;
  const close = text.indexOf('</eval>');
  if (close < 0 || text.slice(0, close).includes('\n')) return;
  try { const value: unknown = JSON.parse(text.slice(6, close)); return Check(PedagogyEvalSchema, value) ? value : undefined; } catch { return; }
}

/** One instance per assistant message, including intermediate tool-call messages. */
export class PedagogyStreamStripper {
  private buffer = '';
  private phase: 'prefix' | 'header' | 'newline' | 'body' = 'prefix';
  push(delta: string): string {
    this.buffer += delta;
    if (this.phase === 'prefix') {
      if (this.buffer !== '<eval>' && '<eval>'.startsWith(this.buffer)) return '';
      this.phase = this.buffer.startsWith('<eval>') ? 'header' : 'body';
    }
    if (this.phase === 'header') {
      const close = this.buffer.indexOf('</eval>'), newline = this.buffer.indexOf('\n');
      if (close >= 0 && (newline < 0 || close < newline)) { this.buffer = this.buffer.slice(close + 7); this.phase = 'newline'; }
      else if (newline >= 0) { this.buffer = this.buffer.slice(newline + 1); this.phase = 'body'; }
      else return '';
    }
    if (this.phase === 'newline') {
      if (!this.buffer || this.buffer === '\r') return '';
      this.buffer = this.buffer.replace(/^\r?\n/, ''); this.phase = 'body';
    }
    const output = this.buffer; this.buffer = ''; return output;
  }
  finish(): string {
    const output = this.phase === 'prefix' || this.phase === 'body' ? this.buffer : this.phase === 'newline' ? this.buffer.replace(/^\r?\n/, '') : '';
    this.buffer = ''; this.phase = 'body'; return output;
  }
}

export interface PedagogyRuntimeState {
  lastActionByConcept: Record<string, TeachingAction | undefined>;
  bannedActionsByConcept: Record<string, TeachingAction[]>;
  activeConceptId?: string;
  activeRegression?: { conceptId: string; turns: number };
  simplifyNextByConcept: Record<string, boolean>;
}
export function createPedagogyState(): PedagogyRuntimeState {
  return { lastActionByConcept: Object.create(null), bannedActionsByConcept: Object.create(null), simplifyNextByConcept: Object.create(null) };
}
export function updatePedagogyState(state: PedagogyRuntimeState, value: PedagogyEval): void {
  if (value.off_topic || !value.concept) return;
  const id = value.concept;
  state.activeConceptId = id;
  const banned = state.bannedActionsByConcept[id] ??= [];
  const last = state.lastActionByConcept[id];
  if (value.last_action_ok === false && last && !banned.includes(last)) banned.push(last);
  if (value.student === 'regressed_solid' && value.regressed_concept) {
    state.activeRegression = { conceptId: value.regressed_concept, turns: state.activeRegression?.conceptId === value.regressed_concept ? state.activeRegression.turns + 1 : 1 };
  } else if (state.activeRegression) state.activeRegression.turns++;
  if (value.student === 'mastered') {
    state.bannedActionsByConcept[id] = []; delete state.simplifyNextByConcept[id];
    if (state.activeRegression?.conceptId === id) delete state.activeRegression;
  } else if (TEACHING_ACTIONS.every(action => banned.includes(action))) {
    state.bannedActionsByConcept[id] = []; state.simplifyNextByConcept[id] = true;
  }
  state.lastActionByConcept[id] = value.this_action;
}
export function pedagogyRunContext(state: PedagogyRuntimeState, defaultConcept?: string) {
  const conceptId = state.activeConceptId ?? defaultConcept;
  const bannedActions = conceptId ? [...(state.bannedActionsByConcept[conceptId] ?? [])] : [];
  const stuck = conceptId ? state.simplifyNextByConcept[conceptId] === true : false;
  // Consume the one-turn fallback when constructing the next chat context.
  if (conceptId) delete state.simplifyNextByConcept[conceptId];
  return { conceptId, lastTeacherAction: conceptId ? state.lastActionByConcept[conceptId] : undefined, bannedActions,
    allowedActions: TEACHING_ACTIONS.filter(action => !bannedActions.includes(action)), activeRegression: state.activeRegression,
    ...(stuck ? { instruction: '卡点降维：拆成更小的前置步骤，或定位具体卡在哪一行、哪个词；换例复测，不重复失败讲解。' } : {}) };
}
export const PEDAGOGY_RULES = `仅正式 teacher 普通聊天回合启用以下协议，finish 回合不输出控制块。
【认知对齐原则】依据 conceptProjection 对齐学生视角：currentConcepts 是本节范围；knownAnchors 中 status="solid" 才是已验证锚点，fragile/regressed 需先核对修复，skipped 不表示已掌握；futureBoundary 严禁提前展开（若学生问起，1~2 句话挡回并拉回本节）。解释机制优先，不拿浅薄比喻替代原理；单轮聚焦 1 个小点，留 1 个明确验证落点。
【强制首行输出】每一条普通聊天回复（包括挡回跑题的回复），第一行必须严格输出单行合法 JSON：<eval>{"student":"opening|wrong_new|regressed_solid|partial|mastered","off_topic":false,"concept":"当前conceptId或null","regressed_concept":"仅regressed_solid时填前置solid的conceptId否则null","last_action_ok":true|false|null,"this_action":"direct_rule|trace_state|counterexample|contrast"}</eval>，然后换行写正文。
【关键判定纪律】
1. 严格区分 wrong_new 与 regressed_solid：学生对本节新概念初学答错标 wrong_new（regressed_concept=null）；只要学生的话违背了 knownAnchors 中 status="solid" 的前置概念核心机制（哪怕同时答对了新概念），必须标 regressed_solid 并填入对应前置 conceptId，且优先参考该前置概念 priorCausalTriple 的 effectiveAction 并排修复。
2. 学生跑题问 futureBoundary 或无关话题时，必须设 off_topic=true（仍须先输出合法 <eval> 行），且不得因此将 last_action_ok 标为 false。
3. 严格服从 run-context 中 pedagogy.allowedActions 与卡点降维指令。`;
