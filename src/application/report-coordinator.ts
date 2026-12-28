import { randomUUID } from 'node:crypto';
import { Check } from 'typebox/value';
import { FINISH_PROMPT, ReportPayloadSchema, reportEvidence, stateFromReport } from '../domain/reports.ts';
import type { ReportPayload, ReportReviewContext, TeachingReport } from '../domain/reports.ts';
import type { LearningCoordinator, LearningStore, OriginalMessage, StoredSession } from './learning-ports.ts';
import { describeSchemaErrors, validateCriteriaCoverage } from '../domain/validation.ts';
import { passed } from '../domain/planning.ts';
import { ApplicationError } from './errors.ts';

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
      reviewReport: (id: string, decision: 'approve' | 'reject', reason: string) => this.review(sessionId, id, decision, reason),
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
      if (original?.role === 'user' && original.text !== FINISH_PROMPT && original.text.includes(ref.quote)) {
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
    const route = this.store.route(session.view.courseId);
    const node = route?.nodes.find((item) => item.id === session.view.nodeId);
    if (!node || route?.version !== session.view.routeVersion) throw new ApplicationError('CONFLICT','教学基于旧路线，不能向新路线提交报告；请保留历史并创建当前版本teacher。');
    validateCriteriaCoverage(payload.criteria, node.criteria.length, 'Criteria coverage mismatch');
    const defined = route.concepts?.length ? new Set(route.concepts.map(concept => concept.id)) : undefined;
    const inScope = new Set(route.nodes.slice(0, route.nodes.indexOf(node) + 1).flatMap(item => item.conceptIds ?? []));
    const seen = new Set<string>();
    for (const [index, concept] of (payload.conceptAssessments ?? []).entries()) {
      const { conceptId } = concept;
      const path = `Invalid report payload: conceptAssessments[${index}]`;
      if (defined) {
        if (seen.has(conceptId)) throw new Error(`${path}.conceptId 重复：${conceptId}`);
        if (!defined.has(conceptId)) throw new Error(`${path}.conceptId 未定义：${conceptId}`);
        if (!inScope.has(conceptId)) throw new Error(`${path}.conceptId 超出当前及前序节点范围：${conceptId}`);
      }
      seen.add(conceptId);
    }
    await this.verifyEvidence(sessionId, payload);
    return this.store.transaction(() => {
      const existing = this.reportForTeacher(sessionId);
      if (existing) return existing;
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
    const node = (this.store.routeAtVersion?.(report.courseId,report.routeVersion) ?? this.store.route(report.courseId))?.nodes.find((item) => item.id === report.nodeId);
    if (!node) throw new Error('Report node missing');
    return { report, criteria: node.criteria, ...await this.verifyEvidence(report.teacherId, report.payload) };
  }
  private async review(mainId: string, id: string, decision: 'approve' | 'reject', reason: string): Promise<TeachingReport> {
    if (!['approve', 'reject'].includes(decision)) throw new ApplicationError('INVALID_INPUT', 'Invalid review decision: decision 只接受 approve 或 reject。');
    if (typeof reason !== 'string' || !reason.trim()) throw new ApplicationError('INVALID_INPUT', 'Invalid review decision: reason 不能为空白。');
    await this.reviewContext(mainId, id);
    return this.store.transaction(() => {
      const report = this.store.report(id)!;
      if (report.status !== 'pending') return report;
      const route = this.store.route(report.courseId);
      const before = this.store.states(report.courseId).find((item) => item.nodeId === report.nodeId);
      report.reviewerId = mainId; report.reason = reason;
      if (!before || route?.status !== 'frozen' || route.version !== report.routeVersion || before.revision !== report.stateRevision) {
        report.status = 'conflict'; report.reason = '路线或学习状态已变化，拒绝覆盖。';
      } else if (decision === 'reject') {
        report.status = 'rejected';
      } else {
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
