import type { ConceptDefinition, ConceptRelation } from './concepts.ts';

export interface NodeDefinition {
  id: string;
  title: string;
  goal: string;
  criteria: string[];
  key?: string;
  dependencies?: string[];
  referenceQuotes?: string[];
  conceptIds?: string[];
}

export interface CourseView {
  id: string;
  title: string;
  goal: string;
  depth: string;
  fixture: boolean;
  workspace?: string;
}

export interface RouteView {
  courseId: string;
  version: number;
  status: 'draft' | 'frozen';
  nodes: NodeDefinition[];
  concepts?: ConceptDefinition[];
  conceptRelations?: ConceptRelation[];
  revision?: number;
  goal?: string;
  depth?: string;
  title?: string;
  confirmedAt?: string;
}

export type NodeStatus = '未开始' | '学习中' | '已完成' | '已跳过';

export interface NodeStateView {
  nodeId: string;
  status: NodeStatus;
  revision: number;
  needsRevalidation?: boolean;
}

export type NodeStatusView = Pick<NodeStateView, 'status' | 'needsRevalidation'>;

export function nodeStatusOf(raw: unknown): NodeStatusView {
  const state = raw as { status?: unknown; progress?: unknown; mastery?: unknown; advanced?: unknown; needsRevalidation?: unknown } | null | undefined;
  const flags = state?.needsRevalidation === true ? { needsRevalidation: true } : {};
  const status = state?.status;
  if (status === '未开始' || status === '学习中' || status === '已完成' || status === '已跳过') return { status, ...flags };

  const { progress, mastery, advanced } = state ?? {};
  if (progress === '用户跳过') return { status: '已跳过', ...flags };
  if (mastery === '已验证' || progress === '诊断通过' || advanced === true) return { status: '已完成', ...flags };
  if (progress === '学习中' || progress === '已完成' || mastery === '验证未通过' || mastery === '验证中' || mastery === '自述理解') {
    return { status: '学习中', ...flags };
  }
  return { status: '未开始', ...flags };
}

export function normalizeNodeState(raw: unknown): NodeStateView {
  const state = raw as { nodeId?: unknown; revision?: unknown } | null | undefined;
  if (typeof state?.nodeId !== 'string' || typeof state.revision !== 'number') throw new Error('节点状态缺少节点 ID 或修订号。');
  return { nodeId: state.nodeId, ...nodeStatusOf(raw), revision: state.revision };
}
