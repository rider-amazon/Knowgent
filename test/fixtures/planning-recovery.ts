import { createLearningApplication } from '../../src/bootstrap.ts';
const [root, courseId] = process.argv.slice(2);
const app = createLearningApplication(root);
try {
  const planning = app.query({ type: 'planning.get', courseId });
  const progress = app.query({ type: 'progress.get', courseId });
  const evidence = app.query({ type: 'evidence.list', courseId });
  const prepared=app.query({type:'teacher.prepare',courseId});if(!prepared.ok||prepared.data.kind!=='teacher-preparation')throw new Error('Missing preparation');const p=prepared.data.preparation;
  const teacher = await app.execute({ type: 'session.next', courseId,selection:{fingerprint:p.fingerprint,reports:Object.fromEntries(p.predecessors.map(n=>[n.node.id,n.reports[0]?.report.id??null]))} });
  if (!planning.ok || planning.data.kind !== 'planning' || !progress.ok || progress.data.kind !== 'progress'
    || !evidence.ok || evidence.data.kind !== 'evidence' || !teacher.ok || teacher.data.kind !== 'session') throw new Error('Restore failed');
  console.log(JSON.stringify({ planningStatus: planning.data.planning.status, currentNodeId: progress.data.progress.currentNodeId,
    preservedEvidence: evidence.data.evidence.length, teacherNodeId: teacher.data.session.nodeId }));
} finally { await app.dispose(); }
