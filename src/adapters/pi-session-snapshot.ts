import { randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';

// Export into an owned staging file so cloning never branches or rewrites the
// live source manager, including setup-only sessions not yet flushed by Pi.
export async function cloneSessionSnapshot(source: SessionManager, root: string): Promise<SessionManager> {
  const directory = join(root, 'sessions');
  const staged = join(directory, `.clone-${randomUUID()}.jsonl`);
  const header = source.getHeader();
  if (!header) throw new Error('Missing source header');
  const serialize = (manager: SessionManager, parentSession?: string) => [
    { ...manager.getHeader()!, ...(parentSession ? { parentSession } : {}) }, ...manager.getEntries(),
  ].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  await writeFile(staged, serialize(source), { flag: 'wx' });
  try {
    const detached = SessionManager.open(staged, directory, root);
    const leaf = source.getLeafId();
    if (leaf) detached.createBranchedSession(leaf);
    else detached.newSession({ parentSession: source.getSessionFile() });
    const target = detached.getSessionFile();
    if (!target || target === staged || detached.getSessionId() === source.getSessionId()) throw new Error('Snapshot identity was not separated');
    // Pi defers setup-only files until the first user turn. Side snapshots must
    // already be durable, even if the user closes/restarts before sending one.
    await writeFile(target, serialize(detached, source.getSessionFile()));
    return SessionManager.open(target, directory, root);
  } finally { await unlink(staged); }
}
