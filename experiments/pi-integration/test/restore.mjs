import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeSession, roles, SessionManager } from './support.mjs';

globalThis.fetch = async () => { throw new Error('Network forbidden in child process'); };
const { config, sessions } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const output = [];
for (const saved of sessions) {
  const manager = SessionManager.open(saved.file);
  assert.equal(manager.getSessionId(), saved.id);
  assert.deepEqual(manager.buildSessionContext(), saved.context);
  const h = await makeSession(config, saved.role, { manager, restoreSelection: true });
  try {
    assert.equal(h.session.model.id, saved.context.model.modelId);
    assert.equal(h.session.thinkingLevel, saved.context.thinkingLevel);
    assert.deepEqual(h.session.getActiveToolNames().sort(), [...roles[saved.role]].sort());
    await h.prompt(`${saved.role}-AFTER_RESTART`);
    assert.ok(JSON.stringify(h.requests[0]).includes(`${saved.role}-PERSISTED`));
    for (const other of sessions) {
      if (other.role !== saved.role) assert.ok(!JSON.stringify(h.requests[0]).includes(`${other.role}-PERSISTED`));
    }
    output.push({ role: saved.role, id: saved.id, restored: true, continued: true, model: h.session.model.id, thinking: h.session.thinkingLevel });
  } finally {
    h.dispose();
  }
}
console.log(JSON.stringify(output));
