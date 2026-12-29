import { Type, type Static } from 'typebox';
import { Check } from 'typebox/value';
import { describeSchemaErrors } from './validation.ts';
import { ApplicationError } from '../application/errors.ts';

export const ExerciseKindSchema = Type.Enum(['single_choice', 'multi_choice', 'fill_blank']);

const idPattern = '^[A-Za-z0-9_-]+$';
const requiredText = '\\S';

export const ExerciseOptionSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 16, pattern: idPattern }),
  text: Type.String({ minLength: 1, maxLength: 1000, pattern: requiredText }),
}, { additionalProperties: false });

export const ExerciseBlankSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 40, pattern: idPattern }),
  label: Type.String({ minLength: 1, maxLength: 200, pattern: requiredText }),
}, { additionalProperties: false });

export const PresentExerciseSchema = Type.Object({
  kind: ExerciseKindSchema,
  prompt: Type.String({ minLength: 1, maxLength: 800, pattern: requiredText, description: '精炼的单点题干（≤800 字），只考 1 个小判断或 1 步小计算；严禁把多道编号小题（1. 2. 3.）打包进同一张题卡。支持 Markdown 与 LaTeX 公式。' }),
  options: Type.Optional(Type.Array(ExerciseOptionSchema, { minItems: 3, maxItems: 5, description: '单选/多选题必填（3~5 个选项，干扰项对应典型误区）；填空题省略。' })),
  blanks: Type.Optional(Type.Array(ExerciseBlankSchema, { minItems: 1, maxItems: 4, description: '填空题必填（1~4 个空位，只围绕同一子点，如单个小计算或 2×2 矩阵元素）；选择题省略。' })),
  allowRationale: Type.Optional(Type.Boolean({ description: '是否附带可选的“一句话说明理由”输入框（选择题推荐 true，防纯蒙）。' })),
  conceptIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200, pattern: requiredText }), { maxItems: 1, description: '可选：本题对准的唯一概念 id（最多 1 个，来自 conceptProjection.currentConcepts）。' })),
}, { additionalProperties: false });

export type PresentExerciseInput = Static<typeof PresentExerciseSchema>;

export interface ExerciseSubmission {
  action: 'answer' | 'skip';
  selectedOptionIds?: string[];
  blankAnswers?: Record<string, string>;
  rationale?: string;
  note?: string;
  submittedAt: string;
}

export interface ExerciseRecord {
  id: string;
  sessionId: string;
  courseId: string;
  runId?: string;
  status: 'pending' | 'submitted' | 'skipped';
  exercise: PresentExerciseInput;
  submission?: ExerciseSubmission;
  createdAt: string;
}

function assertUniqueIds(items: Array<{ id: string }>, label: string): void {
  const seen = new Set<string>();
  for (const { id } of items) {
    if (seen.has(id)) throw new ApplicationError('INVALID_INPUT', label + ' ID 不能重复：' + id);
    seen.add(id);
  }
}

export function validateExerciseSpec(input: unknown): PresentExerciseInput {
  if (!Check(PresentExerciseSchema, input)) {
    throw new ApplicationError('INVALID_INPUT', '交互题格式不正确：' + describeSchemaErrors(PresentExerciseSchema, input));
  }

  const { kind, options, blanks, conceptIds } = input;
  if (kind === 'fill_blank') {
    if (!blanks?.length || options?.length) {
      throw new ApplicationError('INVALID_INPUT', '填空题须提供 1~4 个空位，且不能包含选项。');
    }
    assertUniqueIds(blanks, '填空题的空位');
  } else {
    if (!options || options.length < 3 || blanks?.length) {
      throw new ApplicationError('INVALID_INPUT', '选择题须提供 3~5 个选项，且不能包含空位。');
    }
    assertUniqueIds(options, '选择题的选项');
  }

  return { ...input, ...(conceptIds ? { conceptIds: [...new Set(conceptIds)] } : {}) };
}

export function validateExerciseSubmission(record: ExerciseRecord, input: Omit<ExerciseSubmission, 'submittedAt'>): ExerciseSubmission {
  if (record.status !== 'pending') {
    throw new ApplicationError('CONFLICT', '该交互题已作答或已跳过，不能重复提交。');
  }

  const { action } = input;
  const rationale = input.rationale?.trim();
  const note = input.note?.trim();
  const submission: ExerciseSubmission = { action, submittedAt: new Date().toISOString(), ...(rationale ? { rationale } : {}) };
  if (action === 'skip') return { ...submission, ...(note ? { note } : {}) };

  const { kind, options, blanks } = record.exercise;
  if (kind === 'fill_blank') {
    const answers = Object.entries(input.blankAnswers ?? {});
    if (answers.some(([id]) => !blanks?.some(blank => blank.id === id))) {
      throw new ApplicationError('INVALID_INPUT', '作答包含本题不存在的空位。');
    }
    const filled = answers.map(([id, text]) => [id, text.trim()] as const).filter(([, text]) => text);
    if (!filled.length) throw new ApplicationError('INVALID_INPUT', '请至少填写一个空位。');
    return { ...submission, blankAnswers: Object.fromEntries(filled) };
  }

  const selected = input.selectedOptionIds ?? [];
  if (kind === 'single_choice' && selected.length !== 1) {
    throw new ApplicationError('INVALID_INPUT', '单选题须且只能选择一个选项。');
  }
  const selectedOptionIds = [...new Set(selected)];
  if (!selectedOptionIds.length || selectedOptionIds.some(id => !options?.some(option => option.id === id))) {
    throw new ApplicationError('INVALID_INPUT', '请至少选择一个本题提供的选项。');
  }
  return { ...submission, selectedOptionIds };
}

export const EXERCISE_SKIP_PREFIX = '[暂不作答 · 跳过交互题] ';
export const EXERCISE_ANSWER_PREFIX = '[交互题作答] ';

export function formatExerciseUserMessage(record: ExerciseRecord, submission: ExerciseSubmission): string {
  const { prompt, kind, options, blanks } = record.exercise;
  const characters = Array.from(prompt.trim().replace(/\s+/g, ' '));
  const summary = characters.length > 160 ? characters.slice(0, 159).join('') + '…' : characters.join('');

  if (submission.action === 'skip') {
    const reason = submission.note ?? submission.rationale;
    return [
      EXERCISE_SKIP_PREFIX + summary,
      reason ? '跳过原因：' + reason : '本题暂不作答，请先讲清机制或换个方式引导。',
    ].join('\n');
  }

  const lines = [EXERCISE_ANSWER_PREFIX + summary];
  if (kind === 'fill_blank') {
    for (const blank of blanks ?? []) {
      const answers = submission.blankAnswers ?? {};
      const answer = Object.hasOwn(answers, blank.id) ? answers[blank.id]?.trim() : undefined;
      lines.push('- ' + blank.label + '：' + (answer || '（未填）'));
    }
    if (submission.rationale) lines.push('补充说明：' + submission.rationale);
  } else {
    for (const id of submission.selectedOptionIds ?? []) {
      const option = options?.find(item => item.id === id);
      if (option) lines.push('- ' + option.id + '：' + option.text);
    }
    if (submission.rationale) lines.push('补充理由：' + submission.rationale);
  }
  return lines.join('\n');
}
