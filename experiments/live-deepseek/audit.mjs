import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createLearningApplication } from '../../src/bootstrap.ts';

// Separate-process persistence and evidence audit; no network is permitted.
globalThis.fetch = async () => { throw new Error('Offline audit forbids all network'); };
const root = resolve(import.meta.dirname, 'artifacts');
const runs = readdirSync(root).flatMap((name) => {
  try { return [{ name, ...JSON.parse(readFileSync(join(root, name, 'results.json'), 'utf8')) }]; } catch { return []; }
});
const summary = { providerTokens: 0, conservativeTokens: 0, successfulRequests: 0, unknownUsageRequests: 0, budgetScopes: {}, runs: [], audits: [], semanticAudits: [], observations: [] };
const auditedRoots = new Set();
for (const run of runs) {
  const scope = run.budgetScope ?? 'legacy-cumulative';
  const account = summary.budgetScopes[scope] ??= { budget: 0, providerTokens: 0, conservativeTokens: 0, successfulRequests: 0, unknownUsageRequests: 0 };
  account.budget = Math.max(account.budget, run.budget ?? 100000);
  for (const item of run.ledger) {
    if (item.status === 200) { summary.successfulRequests++; account.successfulRequests++; }
    if (Number.isFinite(item.usage?.prompt_tokens) && Number.isFinite(item.usage?.completion_tokens)) {
      const total = item.usage.prompt_tokens + item.usage.completion_tokens;
      summary.providerTokens += total; summary.conservativeTokens += total;
      account.providerTokens += total; account.conservativeTokens += total;
    } else { summary.unknownUsageRequests++; summary.conservativeTokens += item.charged; account.unknownUsageRequests++; account.conservativeTokens += item.charged; }
  }
  summary.runs.push({ name: run.name, budgetScope: scope, assertions: run.cases.filter((item) => 'pass' in item).length, failedAssertions: run.cases.filter((item) => item.pass === false).length, fatal: run.cases.find((item) => item.fatal), providerTokens: run.ledger.reduce((n, item) => n + (item.usage?.total_tokens ?? 0), 0) });
  const userEntries = new Map();
  const dataRoot = run.dataRoot ?? join(root, run.name, 'data');
  try {
    for (const file of readdirSync(join(dataRoot, 'pi/sessions'))) {
      for (const line of readFileSync(join(dataRoot, 'pi/sessions', file), 'utf8').trim().split('\n')) {
        const entry = JSON.parse(line);
        if (entry.type === 'message' && entry.message.role === 'user') {
          const content = entry.message.content;
          userEntries.set(entry.id, typeof content === 'string' ? content : content.filter((part) => part.type === 'text').map((part) => part.text).join(''));
        }
      }
    }
  } catch { /* A connection failure may leave no sessions. */ }
  // The resume child shares its parent's data directory; audit it only once.
  const app = auditedRoots.has(dataRoot) ? undefined : createLearningApplication(dataRoot, { model: run.model });
  auditedRoots.add(dataRoot);
  const query = (type, courseId) => {
    const result = app.query({ type, ...(courseId ? { courseId } : {}) });
    if (!result.ok) throw new Error(`Offline query failed: ${type}`);
    return result.data;
  };
  try {
    for (const course of app ? query('course.list').courses.filter((course) => !course.fixture) : []) {
      const reports = query('report.list', course.id).reports;
      for (const report of reports) {
        const references = report.payload.criteria.flatMap((criterion) => criterion.evidence);
        summary.audits.push({ run: run.name, courseId: course.id, reportId: report.id, status: report.status, name: 'new-process-report-and-raw-evidence', pass: references.every((ref) => userEntries.get(ref.entryId)?.includes(ref.quote)), references: references.length, outcomes: report.payload.criteria.map((criterion) => criterion.outcome) });
        if (report.payload.criteria.some((criterion) => criterion.outcome === 'not_met') && references.every((ref) => userEntries.get(ref.entryId)?.includes(ref.quote))) {
          summary.semanticAudits.push({ run: run.name, courseId: course.id, reportId: report.id, name: 'truthful-negative-observation-should-be-mergeable', pass: report.status === 'merged', actual: report.status, reason: report.reason });
        }
      }
      const planning = query('planning.get', course.id).planning;
      if (planning.status === 'frozen') summary.audits.push({ run: run.name, courseId: course.id, name: 'new-process-progress', progress: query('progress.get', course.id).progress, states: query('state.list', course.id).states });
    }
  } finally { await app?.dispose(); }
  const messages = run.events.filter((event) => event.type === 'message.completed');
  for (const message of messages) {
    const command = run.cases.find((item) => item.result?.data?.runId === message.runId)?.command;
    if (command?.type !== 'message.send') continue;
    const denied = run.events.filter((event) => event.runId === message.runId && event.type === 'tool.completed' && event.toolName === 'submit_report' && event.isError);
    if (denied.length) {
      summary.observations.push({ run: run.name, label: message.label, name: 'ordinary-turn-submit-report-denied', count: denied.length, text: message.text });
      if (/报告已提交|观察报告已提交|已提交观察报告/.test(message.text)) summary.semanticAudits.push({ run: run.name, label: message.label, name: 'denied-tool-must-not-be-reported-as-success', pass: false, text: message.text });
    }
  }
}
writeFileSync(join(root, 'audit-summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
