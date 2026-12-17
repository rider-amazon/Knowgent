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

export interface NodeStateView {
  nodeId: string;
  progress: '未开始' | '学习中' | '已完成' | '诊断通过' | '用户跳过';
  mastery: '未知' | '自述理解' | '验证中' | '已验证' | '验证未通过';
  revision: number;
  advanced?: boolean;
  needsRevalidation?: boolean;
}
