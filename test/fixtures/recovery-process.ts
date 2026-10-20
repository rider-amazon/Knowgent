import { writeSync } from 'node:fs';
import { createLearningApplication } from '../../src/bootstrap.ts';
import type { TeachingReport } from '../../src/domain/reports.ts';

const [root, mode] = process.argv.slice(2);
const app = createLearningApplication(root);
function data(type: string) {
  const result = app.query({ type, courseId: 'demo' });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.data;
}
async function open(role: 'main' | 'teacher'): Promise<string> {
  const result = await app.execute({ type: role === 'main' ? 'session.open-main' : 'session.open-teacher', courseId: 'demo', ...(role === 'teacher' ? { nodeId: 'loop' } : {}) });
  if (!result.ok || result.data.kind !== 'session') throw new Error(JSON.stringify(result));
  return result.data.session.id;
}
try {
  if (mode === 'crash-after-report' || mode === 'crash-after-merge') {
    const main = await open('main'); const teacher = await open('teacher');
    await app.execute({ type: 'message.send', sessionId: teacher, text: '开始' });
    await app.execute({ type: 'message.send', sessionId: teacher, text: '6' });
    app.subscribe((event) => {
      if (event.type === 'report.updated' && event.report.status === (mode === 'crash-after-report' ? 'pending' : 'merged')) {
        writeSync(1, JSON.stringify({ checkpoint: mode === 'crash-after-report' ? 'report-persisted' : 'state-committed', main, teacher, reportId: event.report.id }));
        process.exit(0);
      }
    });
    await app.execute({ type: 'session.finish', sessionId: teacher });
    if (mode === 'crash-after-merge') {
      const reports = data('report.list');
      if (reports.kind !== 'reports') throw new Error('Missing report');
      await app.execute({ type: 'report.review', sessionId: main, reportId: reports.reports[0].id });
    }
    throw new Error('Did not hit crash checkpoint');
  }
  const sessions = data('session.list'); const reports = data('report.list');
  if (sessions.kind !== 'sessions' || reports.kind !== 'reports') throw new Error('Wrong query output');
  const main = sessions.sessions.find((item) => item.role === 'main')!;
  const teacher = sessions.sessions.find((item) => item.role === 'teacher')!;
  const report: TeachingReport = reports.reports[0];
  const history = app.query({ type: 'conversation.get', sessionId: teacher.id });
  const result = await app.execute({ type: 'report.review', sessionId: main.id, reportId: report.id });
  if (!result.ok) throw new Error(JSON.stringify(result));
  const state = data('state.list'); const evidence = data('evidence.list'); const after = data('report.list');
  if (state.kind !== 'states' || evidence.kind !== 'evidence' || after.kind !== 'reports') throw new Error('Wrong output');
  console.log(JSON.stringify({ beforeStatus: report.status, afterStatus: after.reports[0].status,
    mainId: main.id, teacherId: teacher.id, reportId: report.id, state: state.states[0], evidenceCount: evidence.evidence.length,
    interruptedTeacher: teacher.interrupted === true,
    historyPreserved: history.ok && history.data.kind === 'conversation' && history.data.messages.some((message) => message.text === '6'),
  }));
} finally { await app.dispose(); }
