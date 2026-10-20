import type { Draft, LearningRequest } from '../domain/planning.ts';
import { ApplicationError } from '../application/errors.ts';

export interface FixtureExercise { prompt: string; answer: string; explanation: string }
export const fixtureNodes = [
  { key: 'arithmetic', title: '表达式与变量', goal: '理解 Python 基础加法表达式', criteria: ['正确计算 1 + 2 的结果'], dependencies: [] },
  { key: 'range', title: 'range 迭代范围', goal: '理解 range(3) 产生的整数序列', criteria: ['按逗号分隔写出 range(3) 的整数序列'], dependencies: ['arithmetic'] },
  { key: 'loop', title: '循环求和', goal: '理解 range(4) 的循环累加', criteria: ['正确计算 sum(range(4)) 的结果'], dependencies: ['range'] },
];
const exercises: Record<string, FixtureExercise> = {
  '正确计算 1 + 2 的结果': { prompt: '1 + 2', answer: '3', explanation: '整数相加得到新的整数，变量可以保存表达式的结果。' },
  '按逗号分隔写出 range(3) 的整数序列': { prompt: 'range(3) 的整数序列（逗号分隔）', answer: '0,1,2', explanation: 'range 从 0 开始，终点 3 不包含在序列中。' },
  '正确计算 sum(range(4)) 的结果': { prompt: 'sum(range(4))', answer: '6', explanation: 'for 循环可逐个累加 range(4) 中的 0、1、2、3。' },
};
export function exerciseFor(criteria: string[]): FixtureExercise {
  const exercise = criteria.length === 1 ? exercises[criteria[0]] : undefined;
  if (!exercise) throw new ApplicationError('NOT_SUPPORTED', '离线验收只支持内置 Python 练习；自定义完成标准请配置真实模型。');
  return exercise;
}
export function sameAnswer(value: string, expected: string): boolean { return value.replace(/\s/g, '').replace(/，/g, ',') === expected; }
export function fixtureDraft(input: LearningRequest): Draft {
  if (!/python/i.test(input.goal) || !/基础|入门|循环|range|for/i.test(input.goal)) {
    throw new ApplicationError('NOT_SUPPORTED', '默认离线规划仅支持 Python 入门／循环基础验收；其他学习目标需要真实模型配置。');
  }
  return { title: 'Python 循环基础（离线验收草案）', goal: input.goal, depth: input.depth!, nodes: structuredClone(fixtureNodes) };
}
