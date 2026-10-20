import { writeSync } from 'node:fs';
import { createLearningApplication } from '../../src/bootstrap.ts';

globalThis.fetch = async () => { throw new Error('Offline side recovery forbids network'); };
const [root, mode, requested] = process.argv.slice(2);
const app = createLearningApplication(root);
async function execute(command: unknown) {
  const r = await app.execute(command); if (!r.ok) throw new Error(JSON.stringify(r)); return r.data;
}
function query(type: string) {
  const r = app.query({ type, courseId: 'demo' }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.data;
}
try {
  if (mode === 'crash-side') {
    const source = await execute({ type: 'session.open-main', courseId: 'demo' });
    if (source.kind !== 'session') throw new Error('Missing source');
    await execute({ type: 'message.send', sessionId: source.session.id, text: 'SOURCE_BEFORE_CRASH' });
    const side = await execute({ type: 'session.open-side', sourceSessionId: source.session.id });
    if (side.kind !== 'session') throw new Error('Missing side');
    app.subscribe((event) => {
      if (event.sessionId === side.session.id && event.type === 'message.delta') {
        writeSync(1, JSON.stringify({ sideId: side.session.id, sourceId: source.session.id })); process.exit(0);
      }
    });
    await execute({ type: 'message.send', sessionId: side.session.id, text: 'SIDE_INTERRUPTED_TURN' });
    throw new Error('Crash checkpoint not reached');
  }
  const before = query('session.list');
  if (before.kind !== 'sessions') throw new Error('Missing sessions');
  const side = before.sessions.find((item) => item.id === requested);
  if (!side) throw new Error('Missing persisted side');
  await execute({ type: 'session.resume', sessionId: side.id });
  await execute({ type: 'message.send', sessionId: side.id, text: 'NEW_PROCESS_SIDE_ONLY' });
  const history = app.query({ type: 'conversation.get', sessionId: side.id });
  const source = app.query({ type: 'conversation.get', sessionId: side.sourceSessionId });
  writeSync(1, JSON.stringify({ before: side, history, source, states: query('state.list'), reports: query('report.list') }));
} finally { await app.dispose(); }
