import { randomUUID } from 'node:crypto';
import { Check } from 'typebox/value';
import { FINISH_PROMPT, ReportPayloadSchema, reportEvidence, stateFromReport, validateAcceptedProposedConceptIds } from '../domain/reports.ts';
import type { ReportPayload, ReportReviewContext, TeachingReport } from '../domain/reports.ts';
import type { LearningCoordinator, LearningStore, OriginalMessage, StoredSession } from './learning-ports.ts';
import { describeSchemaErrors, validateCriteriaCoverage } from '../domain/validation.ts';
import { passed } from '../domain/planning.ts';
import { ApplicationError } from './errors.ts';
import { deriveConceptOutcome, proposedRelationToEdge, validateConceptOrder, validateConcepts, validateProposedConcept, type ProposedConceptRecord } from '../domain/concepts.ts';
import type { NodeDefinition, RouteView } from '../domain/types.ts';

function routeWithProposedConcepts(route: RouteView, nodeId: string, proposals: readonly ProposedConceptRecord[]): RouteView {
  const nextRoute = structuredClone(route);
  const targetNode = nextRoute.nodes.find(node => node.id === nodeId);
  if (!targetNode) throw new ApplicationError('CONFLICT', '补录概念所属节点已失效。');
  (nextRoute.concepts ??= []).push(...proposals.map(({ id, name, scopeNote }) => ({ id, name, scopeNote })));
  (targetNode.conceptIds ??= []).push(...proposals.map(({ id }) => id));
  (nextRoute.conceptRelations ??= []).push(...proposals.flatMap(proposal =>
    proposal.relations.map(relation => proposedRelationToEdge(proposal.id, relation))));
  validateConcepts(nextRoute.concepts, nextRoute.conceptRelations, nextRoute.nodes.flatMap(node => node.conceptIds ?? []));
  validateConceptOrder(nextRoute.nodes, nextRoute.conceptRelations, true);
  return nextRoute;
}

function validateSubmittedConcepts(route: RouteView, node: NodeDefinition, payload: ReportPayload): void {
  const defined = new Set(route.concepts?.map(concept => concept.id));
  const inScope = new Set(route.nodes.slice(0, route.nodes.indexOf(node) + 1).flatMap(item => item.conceptIds ?? []));
  const proposals = payload.proposedConcepts ?? [];
  if (proposals.length) {
    if (!defined.size) throw new Error('本课程未建立概念图，无法提交 proposedConcepts。');
    const assessmentIds = new Set(payload.conceptAssessments?.map(concept => concept.conceptId));
    const proposedIds = new Set<string>();
    for (const [index, proposal] of proposals.entries()) {
      const path = `proposedConcepts[${index}]`;
      validateProposedConcept(proposal, index);
      if (defined.has(proposal.id)) throw new Error(`${path}.id 与路线已有概念重复：${proposal.id}`);
      if (proposedIds.has(proposal.id)) throw new Error(`${path}.id 与本报告其他提案重复：${proposal.id}`);
      if (assessmentIds.has(proposal.id)) throw new Error(`${path}.id 与 conceptAssessments 的 conceptId 重复：${proposal.id}`);
      proposedIds.add(proposal.id);
      for (const [position, { targetConceptId, direction }] of proposal.relations.entries()) {
        const field = `${path}.relations[${position}].targetConceptId`;
        if (!defined.has(targetConceptId)) throw new Error(`${field} 未在路线中定义：${targetConceptId}`);
        if (!inScope.has(targetConceptId)) throw new Error(`${field} 超出当前及前序节点范围：${targetConceptId}`);
        if (direction === 'target_requires_new' && !node.conceptIds?.includes(targetConceptId)) {
          throw new Error(`${field}：前序节点概念 ${targetConceptId} 不能依赖当前节点新补录概念（先修时间倒挂）。`);
        }
      }
      proposal.outcome = deriveConceptOutcome(proposal.facts);
    }
    routeWithProposedConcepts(route, node.id, proposals);
  }

  if (!defined.size) return;
  const seen = new Set<string>();
  for (const [index, { conceptId }] of (payload.conceptAssessments ?? []).entries()) {
    const path = `Invalid report payload: conceptAssessments[${index}]`;
    if (seen.has(conceptId)) throw new Error(`${path}.conceptId 重复：${conceptId}`);
    if (!defined.has(conceptId)) throw new Error(`${path}.conceptId 未定义：${conceptId}`);
    if (!inScope.has(conceptId)) throw new Error(`${path}.conceptId 超出当前及前序节点范围：${conceptId}`);
    seen.add(conceptId);
  }
}

function normalizeEvidenceWhitespace(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\\\s+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function matchesOriginalQuote(originalText: string, quote: string): boolean {
  if (originalText.includes(quote)) return true;
  const normQuote = normalizeEvidenceWhitespace(quote);
  return normQuote.length > 0 && normalizeEvidenceWhitespace(originalText).includes(normQuote);
}

export class ReportCoordinator implements LearningCoordinator {
  private readonly store: LearningStore;
  private readonly readOriginal: (sessionId: string, entryId: string) => Promise<OriginalMessage | undefined>;
  constructor(store: LearningStore, readOriginal: (sessionId: string, entryId: string) => Promise<OriginalMessage | undefined>) {
    this.store = store; this.readOriginal = readOriginal;
  }
  private session(id: string): StoredSession {
    const record = this.store.sessions().find((item) => item.view.id === id);
    if (!record || this.store.isSessionBlocked?.(id,record.view.courseId)) throw new Error('Unknown or deleting teaching session');
    return record;
  }
  register(record: StoredSession): void {
    this.store.transaction(() => {
      if (record.view.role === 'teacher') {
        const before = this.store.states(record.view.courseId).find((item) => item.nodeId === record.view.nodeId);
        if (!before) throw new Error('Missing node state');
        const route = this.store.route(record.view.courseId);
        if (route?.version !== record.view.routeVersion || route.status !== 'frozen'
          || (record.stateRevision !== undefined && record.stateRevision !== before.revision)) throw new Error('Context changed while opening teacher');
        const target = route.nodes.findIndex((node) => node.id === record.view.nodeId);
        if (target < 0 || route.nodes.slice(0, target).some((node) => !passed(this.store.states(record.view.courseId).find((state) => state.nodeId === node.id)))) {
          throw new ApplicationError('PREREQUISITE_NOT_MET', '前置节点尚未通过或明确跳过。');
        }
        const after = before.status === '未开始' ? { ...before, status: '学习中' as const, revision: before.revision + 1 } : before;
        if (after !== before) {
          this.store.setState(record.view.courseId, after);
          this.store.addChange({ id: randomUUID(), courseId: record.view.courseId, nodeId: before.nodeId,
            actorId: record.view.id, before, after, reason: '用户进入正式节点教学', timestamp: new Date().toISOString() });
        }
        record.stateRevision = after.revision;
      }
      this.store.saveSession(record);
    });
  }
  bindings(sessionId: string) {
    return {
      submitReport: (payload: unknown) => this.submit(sessionId, payload),
      reviewReport: (id: string, decision: 'approve' | 'reject', reason: string, acceptedProposedConceptIds?: string[]) =>
        this.review(sessionId, id, decision, reason, acceptedProposedConceptIds),
    };
  }
  reportForTeacher(sessionId: string): TeachingReport | undefined {
    const session = this.session(sessionId);
    return this.store.reports(session.view.courseId).find((item) => item.teacherId === sessionId);
  }
  private async verifyEvidence(teacherId: string, payload: ReportPayload): Promise<Pick<ReportReviewContext, 'evidence' | 'surroundingContext'>> {
    const originals = new Map<string, OriginalMessage | undefined>();
    const messages = new Map<string, OriginalMessage>();
    const failures: string[] = [];
    let invalidCount = 0;
    for (const { path, ref } of reportEvidence(payload)) {
      if (!originals.has(ref.entryId)) originals.set(ref.entryId, await this.readOriginal(teacherId, ref.entryId));
      const original = originals.get(ref.entryId);
      if (original?.role === 'user' && original.text !== FINISH_PROMPT && matchesOriginalQuote(original.text, ref.quote)) {
        messages.set(ref.entryId, original);
        continue;
      }
      invalidCount++;
      if (failures.length >= 5) continue;
      const reason = !original ? 'entryId 不存在'
        : original.role !== 'user' || original.text === FINISH_PROMPT ? '该条目不是学生消息'
        : `引文不是该条学生消息的逐字子串（该条实际内容开头为：“${original.text.slice(0, 100)}”）`;
      failures.push(`${path} (entryId=${ref.entryId}): ${reason}`);
    }
    if (invalidCount) {
      const more = invalidCount > failures.length ? `；另有 ${invalidCount - failures.length} 条无效引用` : '';
      throw new ApplicationError('RUNTIME_ERROR', `Invalid evidence reference: ${failures.join('；')}${more}。请调用 read_observations 核对真实 entryId 与原文子串。`);
    }
    for (const [index, criterion] of payload.criteria.entries()) {
      if (criterion.outcome !== 'not_tested' && !criterion.evidence.length) {
        throw new Error(`Invalid report payload: criteria[${index}].evidence: Observation requires user evidence`);
      }
    }
    for (const [index, concept] of (payload.conceptAssessments ?? []).entries()) {
      if ((concept.facts?.tested ?? (concept.outcome !== 'not_tested')) && !concept.evidence.length) {
        throw new Error('Invalid report payload: conceptAssessments[' + index + '].evidence (' + concept.conceptId
          + '): 已检验概念（tested=true）必须提供至少 1 条原始学生作答引文');
      }
    }
    const ordered = [...messages].sort(([, a], [, b]) => (a.turn ?? Infinity) - (b.turn ?? Infinity));
    const evidence = ordered.map(([entryId, { text }]) => ({ entryId, text }));
    const surroundingContext = ordered.flatMap(([entryId, { turn, teacherPrompt }]) =>
      turn !== undefined || teacherPrompt ? [{ entryId, turn, teacherPrompt }] : []);
    return { evidence, ...(surroundingContext.length ? { surroundingContext } : {}) };
  }
  private async submit(sessionId: string, input: unknown): Promise<TeachingReport> {
    const session = this.session(sessionId);
    if (session.view.role !== 'teacher' || !session.view.nodeId || session.stateRevision === undefined) throw new Error('Only teacher can submit');
    if (!Check(ReportPayloadSchema, input)) throw new Error('Invalid report payload: ' + describeSchemaErrors(ReportPayloadSchema, input));
    const payload = structuredClone(input);
    await this.verifyEvidence(sessionId, payload);
    return this.store.transaction(() => {
      const route = this.store.route(session.view.courseId);
      const node = route?.nodes.find((item) => item.id === session.view.nodeId);
      if (!node || route?.version !== session.view.routeVersion) throw new ApplicationError('CONFLICT','教学基于旧路线，不能向新路线提交报告；请保留历史并创建当前版本teacher。');
      const existing = this.reportForTeacher(sessionId);
      if (existing) return existing;
      validateCriteriaCoverage(payload.criteria, node.criteria.length, 'Criteria coverage mismatch');
      validateSubmittedConcepts(route, node, payload);
      const report: TeachingReport = { id: randomUUID(), courseId: session.view.courseId, nodeId: session.view.nodeId!, teacherId: sessionId,
        routeVersion: session.view.routeVersion, stateRevision: session.stateRevision!, payload, status: 'pending', createdAt: new Date().toISOString() };
      this.store.saveReport(report);
      return report;
    });
  }
  async reviewContext(mainId: string, reportId: string): Promise<ReportReviewContext> {
    const main = this.session(mainId);
    const report = this.store.report(reportId);
    if (main.view.role !== 'main' || !report || main.view.courseId !== report.courseId) throw new Error('Review scope denied');
    const route = this.store.routeAtVersion?.(report.courseId, report.routeVersion) ?? this.store.route(report.courseId);
    const node = route?.nodes.find((item) => item.id === report.nodeId);
    if (!node) throw new Error('Report node missing');
    return {
      report, criteria: node.criteria,
      ...(route?.version === report.routeVersion && route.concepts ? { existingConcepts: route.concepts } : {}),
      ...await this.verifyEvidence(report.teacherId, report.payload),
    };
  }
  private async review(mainId: string, id: string, decision: 'approve' | 'reject', reason: string, acceptedProposedConceptIds?: string[]): Promise<TeachingReport> {
    if (!['approve', 'reject'].includes(decision)) throw new ApplicationError('INVALID_INPUT', 'Invalid review decision: decision 只接受 approve 或 reject。');
    if (typeof reason !== 'string' || !reason.trim()) throw new ApplicationError('INVALID_INPUT', 'Invalid review decision: reason 不能为空白。');
    await this.reviewContext(mainId, id);
    return this.store.transaction(() => {
      const report = this.store.report(id);
      if (!report) throw new ApplicationError('NOT_FOUND', '报告已不存在。');
      validateAcceptedProposedConceptIds(report.payload, acceptedProposedConceptIds);
      if (report.status !== 'pending') return report;
      const route = this.store.route(report.courseId);
      const before = this.store.states(report.courseId).find((item) => item.nodeId === report.nodeId);
      report.reviewerId = mainId; report.reason = reason;
      if (!before || route?.status !== 'frozen' || route.version !== report.routeVersion || before.revision !== report.stateRevision) {
        report.status = 'conflict'; report.reason = '路线或学习状态已变化，拒绝覆盖。';
      } else if (decision === 'reject') {
        report.status = 'rejected';
      } else {
        validateAcceptedProposedConceptIds(report.payload, acceptedProposedConceptIds, true);
        if (report.payload.proposedConcepts?.length) {
          const accepted = new Set(acceptedProposedConceptIds);
          const proposals = report.payload.proposedConcepts.filter(proposal => accepted.has(proposal.id));
          if (proposals.length) {
            const nextRoute = routeWithProposedConcepts(route, report.nodeId, proposals);
            if (!this.store.saveRoute) throw new Error('当前存储不支持保存补录概念。');
            this.store.saveRoute(nextRoute);
            const assessments = report.payload.conceptAssessments ??= [];
            for (const { id: conceptId, facts, note, evidence } of proposals) {
              if (!assessments.some(assessment => assessment.conceptId === conceptId)) {
                assessments.push({ conceptId, outcome: deriveConceptOutcome(facts), facts, note, evidence });
              }
            }
          }
          report.acceptedProposedConceptIds = proposals.map(proposal => proposal.id);
        }
        const after = stateFromReport(before, report.payload);
        this.store.setState(report.courseId, after);
        for (const criterion of report.payload.criteria) for (const ref of criterion.evidence) {
          this.store.addEvidence({ id: randomUUID(), reportId: report.id, courseId: report.courseId, nodeId: report.nodeId,
            sessionId: report.teacherId, entryId: ref.entryId, quote: ref.quote, criterion: criterion.index, source: 'Agent发起' });
        }
        this.store.addChange({ id: randomUUID(), courseId: report.courseId, nodeId: report.nodeId, actorId: mainId, reportId: report.id,
          before, after, reason, timestamp: new Date().toISOString() });
        report.status = 'merged';
      }
      this.store.saveReport(report);
      return report;
    });
  }
  reports(courseId: string) { return this.store.reports(courseId); }
  evidence(courseId: string) { return this.store.evidence(courseId); }
  changes(courseId: string) { return this.store.changes(courseId); }
  close(): void { this.store.close(); }
}
