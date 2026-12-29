import { mkdtemp, mkdir, writeFile, readFile, rm, access, symlink } from 'node:fs/promises';
import { join, resolve, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ApplicationError } from '../src/application/errors.ts';
import type { RuntimeBindings } from '../src/application/learning-ports.ts';
import type { ProposedConceptRecord } from '../src/domain/concepts.ts';
import { TeachingBackend } from '../src/application/backend.ts';
import { RunScheduler, type Task } from '../src/application/run-scheduler.ts';
import { orderedNodes, insertNode, removeNode, type Canvas } from '../src/domain/route-editor.ts';
import { startBackendServer } from '../src/web/server.ts';
import { extract } from '../src/adapters/local-files.ts';
import Database from 'better-sqlite3';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const roots:string[]=[], apps:TeachingBackend[]=[];const network=globalThis.fetch;
beforeEach(()=>{vi.stubGlobal('fetch',((url:RequestInfo|URL,...args:Parameters<typeof fetch> extends [unknown,...infer R]?R:never)=>{const target=new URL(typeof url==='string'?url:url instanceof URL?url.href:url.url);if(target.hostname!=='127.0.0.1')throw new Error('Paid network forbidden');return network(url,...args);}) as typeof fetch);});
afterEach(async()=>{vi.restoreAllMocks();for(const a of apps.splice(0))await a.dispose();vi.unstubAllGlobals();for(const root of roots.splice(0)){if(dirname(root)!==resolve(tmpdir())||!basename(root).startsWith('teacher-backend-'))throw new Error('Unsafe cleanup');await rm(root,{recursive:true,force:true});}});
async function setup(){const root=await mkdtemp(join(tmpdir(),'teacher-backend-'));roots.push(root);const app=new TeachingBackend(join(root,'data'));apps.push(app);const workspace=join(root,'workspace');await mkdir(workspace);return {root,app,workspace};}
async function command(app:TeachingBackend,input:unknown):Promise<any>{const r:any=await app.execute(input);if(!r.ok)throw new Error(JSON.stringify(r));return r.data;}
async function query(app:TeachingBackend,input:unknown):Promise<any>{const r:any=await app.query(input);if(!r.ok)throw new Error(JSON.stringify(r));return r.data;}
async function teaching(app:TeachingBackend,workspace:string){return (await command(app,{type:'teaching.create',title:'中文教学名称',workspace})).session;}
function canvas(ids=['A','B','C','D']):Canvas{return {title:'路线',goal:'课程目标',depth:'掌握',nodes:ids.map(id=>({id,title:id,goal:`${id}目标`,criteria:['正确计算 sum(range(4)) 的结果']})),edges:ids.slice(1).map((id,i)=>({from:ids[i],to:id}))};}
async function formal(app:TeachingBackend,courseId:string,value=canvas()){return command(app,{type:'route.save-formal',courseId,expectedVersion:0,canvas:value,choices:{}});}
function learned(app:TeachingBackend,courseId:string){for(const id of ['A','B'])app.store.setState(courseId,{nodeId:id,status:'已完成',revision:1});}
async function send(app:TeachingBackend,sessionId:string,text:string){const task=await command(app,{type:'message.send',sessionId,text});await app.scheduler.idle();return app.scheduler.list().find(t=>t.id===task.id)!;}

describe('7A route and progression',()=>{
  it('keeps theme style independent from appearance and restores legacy settings',async()=>{
    const {app,root}=await setup();
    app.store.put('settings','global','',{theme:'dark',concurrency:3,revision:5});
    expect(await query(app,{type:'settings.get'})).toMatchObject({themeStyle:'vercel',theme:'dark',revision:5});
    expect(await app.execute({type:'settings.update',expectedRevision:5,patch:{themeStyle:'unknown'}})).toMatchObject({ok:false});
    expect(app.settings.get().revision).toBe(5);
    expect(await command(app,{type:'settings.update',expectedRevision:5,patch:{themeStyle:'caffeine'}})).toMatchObject({themeStyle:'caffeine',theme:'dark',concurrency:3,revision:6});
    await command(app,{type:'settings.update',expectedRevision:6,patch:{theme:'system'}});
    await app.dispose();
    const restored=new TeachingBackend(join(root,'data'));apps.push(restored);
    expect(await query(restored,{type:'settings.get'})).toMatchObject({themeStyle:'caffeine',theme:'system',concurrency:3,revision:7});
    expect(await command(restored,{type:'settings.update',expectedRevision:7,patch:{themeStyle:'vercel'}})).toMatchObject({themeStyle:'vercel',theme:'system',revision:8});
  });
  it('persists same-name session numbers across deletion, restart and legacy migration',async()=>{
    const {app,root}=await setup();
    const first=await command(app,{type:'session.open-main',courseId:'demo'});
    const side1=(await command(app,{type:'session.open-side',sourceSessionId:first.session.id})).session;
    const side2=(await command(app,{type:'session.open-side',sourceSessionId:first.session.id})).session;
    expect(side1).toMatchObject({displayName:'侧聊 · 主教学',displayNumber:1});
    expect(side2.displayNumber).toBe(2);
    await command(app,{type:'side.delete',sessionId:side1.id,confirm:true});
    await app.dispose();
    const db=new Database(join(root,'data','teaching.sqlite'));
    const stored=JSON.parse((db.prepare('SELECT data FROM sessions WHERE id=?').get(first.session.id) as {data:string}).data);
    delete stored.view.displayName;delete stored.view.displayNumber;
    db.prepare("DELETE FROM backend_objects WHERE kind='session-number' AND id=?").run(JSON.stringify(['demo','main','主教学']));
    db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(stored),first.session.id);db.close();
    const restored=new TeachingBackend(join(root,'data'));apps.push(restored);
    const sessions=(await query(restored,{type:'session.list',courseId:'demo'})).sessions;
    expect(sessions.find((s:any)=>s.id===first.session.id)).toMatchObject({displayName:'主教学',displayNumber:1});
    const side3=(await command(restored,{type:'session.open-side',sourceSessionId:first.session.id})).session;
    expect(side3).toMatchObject({displayName:'侧聊 · 主教学',displayNumber:3});
    const teacher=(await command(restored,{type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
    expect(teacher).toMatchObject({nodeTitle:'循环求和',displayName:'循环求和',displayNumber:1});
    const job=await command(restored,{type:'message.send',sessionId:teacher.id,text:'你好'});
    expect(Number.isFinite(Date.parse(job.submittedAt))).toBe(true);
    await restored.scheduler.idle();
  });
  it('COURSE-01/02/03/06: title/workspace only → Pi main tools → draft → explicit confirm',async()=>{
    const {app,workspace}=await setup(),main=await teaching(app,workspace);
    expect(app.store.course(main.courseId)).toMatchObject({title:'中文教学名称',goal:'',workspace});
    expect(await app.execute({type:'session.next',courseId:main.courseId})).toMatchObject({ok:false});
    for(const text of ['学习 Python 循环基础','零基础','能完成基础练习'])expect((await send(app,main.id,text)).status).toBe('succeeded');
    expect(app.store.route(main.courseId)).toBeUndefined();const e=app.revisions.get(main.courseId,'draft')!;expect(e.history[e.cursor].nodes.length).toBeGreaterThan(0);
    expect(app.store.planning(main.courseId)?.input).toMatchObject({goal:'学习 Python 循环基础',basis:'零基础',depth:'能完成基础练习'});expect((await query(app,{type:'card.list',sessionId:main.id})).some((card:any)=>card.type==='route')).toBe(true);
    await command(app,{type:'route.confirm',courseId:main.courseId,expectedRevision:e.revision,confirm:true});
    expect(app.store.route(main.courseId)?.status).toBe('frozen');expect(app.store.course(main.courseId)?.title).toBe('中文教学名称');
  });
  it('RT-01/05: incomplete editor persists, unified undo/redo and fork truncation',async()=>{
    const {app,workspace,root}=await setup(),m=await teaching(app,workspace);const empty:Canvas={title:'',goal:'',depth:'',nodes:[],edges:[]};
    app.revisions.save(m.courseId,'draft',0,empty);app.revisions.save(m.courseId,'draft',1,canvas());
    expect(app.revisions.move(m.courseId,'draft',2,-1).cursor).toBe(0);
    app.revisions.save(m.courseId,'draft',3,canvas(['X']));expect(()=>app.revisions.move(m.courseId,'draft',4,1)).toThrow();
    await app.dispose();const restored=new TeachingBackend(join(root,'data'));apps.push(restored);expect(restored.revisions.get(m.courseId,'draft')?.history).toHaveLength(2);
    expect(await restored.execute({type:'route.save-formal',courseId:m.courseId,expectedVersion:0,canvas:empty,choices:{}})).toMatchObject({ok:false,error:{code:'INVALID_ROUTE'}});
  });
  it.each(['branch','cycle','self','disconnected','missing','duplicate','merge'])('RT-02 invalid %s does not apply',async(kind)=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace),v=canvas(['A','B','C']);
    if(kind==='branch')v.edges=[{from:'A',to:'B'},{from:'A',to:'C'}];if(kind==='cycle')v.edges=[{from:'A',to:'B'},{from:'B',to:'A'}];if(kind==='self')v.edges=[{from:'A',to:'A'},{from:'B',to:'C'}];if(kind==='disconnected')v.edges=[];if(kind==='missing')v.edges[0].to='NO';if(kind==='duplicate')v.nodes[1].id='A';if(kind==='merge')v.edges=[{from:'A',to:'C'},{from:'B',to:'C'}];
    expect(await app.execute({type:'route.save-formal',courseId:m.courseId,expectedVersion:0,canvas:v,choices:{}})).toMatchObject({ok:false,error:{code:'INVALID_ROUTE'}});expect(app.store.route(m.courseId)).toBeUndefined();
  });
  it('RT-02/04: chain order comes from edges; insertion and deletion reconnect',()=>{
    let v=canvas(['A','B','C']);v.nodes.reverse();expect(orderedNodes(v).map(n=>n.id)).toEqual(['A','B','C']);v=insertNode(v,{id:'X',title:'X',goal:'x',criteria:['x']},'A','B');v=removeNode(v,'B');expect(orderedNodes(v).map(n=>n.id)).toEqual(['A','X','C']);
  });
  it('RT-09/10/11/13 and ST-01/04/05: stale proposal, choices, nonblocking revalidation',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);learned(app,m.courseId);
    const v=canvas();v.nodes[0].goal='新目标';app.revisions.save(m.courseId,'proposal',0,v);
    expect(await app.execute({type:'route.save-formal',courseId:m.courseId,expectedVersion:1,canvas:v,choices:{}})).toMatchObject({ok:false});expect(app.store.route(m.courseId)?.version).toBe(1);
    await command(app,{type:'route.save-formal',courseId:m.courseId,expectedVersion:1,canvas:v,choices:{A:'revalidate'}});
    expect(app.store.states(m.courseId).find(s=>s.nodeId==='A')).toMatchObject({status:'已完成',needsRevalidation:true});
    expect((await query(app,{type:'progress.get',courseId:m.courseId})).progress.currentNodeId).toBe('C');
    expect(await app.execute({type:'proposal.confirm',courseId:m.courseId,expectedVersion:2,expectedRevision:1,choices:{},confirm:true})).toMatchObject({ok:false});
    expect(await app.execute({type:'session.open-teacher',courseId:m.courseId,nodeId:'A'})).toMatchObject({ok:true});
    expect(await app.execute({type:'session.open-teacher',courseId:m.courseId,nodeId:'D'})).toMatchObject({ok:false,error:{code:'PREREQUISITE_NOT_MET'}});
    expect(app.store.objects('notification')).not.toHaveLength(0);
  });
  it.each(['delete-current','insert-before','move-before'])('ST mapping confirmed: %s',async(kind)=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);learned(app,m.courseId);
    const ids=kind==='delete-current'?['A','B','D']:kind==='insert-before'?['A','X','B','C','D']:['A','B','D','C'];
    await command(app,{type:'route.save-formal',courseId:m.courseId,expectedVersion:1,canvas:canvas(ids),choices:{}});
    expect((await query(app,{type:'progress.get',courseId:m.courseId})).progress.currentNodeId).toBe(kind==='delete-current'?'D':'C');
    if(kind!=='delete-current')expect(app.store.states(m.courseId).find(s=>s.nodeId===(kind==='insert-before'?'X':'D'))).toMatchObject({status:'已跳过'});
    if(kind==='delete-current')expect(app.store.routeHistory(m.courseId)[0].nodes.some(n=>n.id==='C')).toBe(true);
  });
  it('RT-15 transaction fault rolls back route, states and notifications',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);const before=app.store.states(m.courseId);const spy=vi.spyOn(app.store,'archiveRoute').mockImplementation(()=>{throw new Error('injected');});
    expect(await app.execute({type:'route.save-formal',courseId:m.courseId,expectedVersion:1,canvas:canvas(),choices:{}})).toMatchObject({ok:false});expect(app.store.route(m.courseId)?.version).toBe(1);expect(app.store.states(m.courseId)).toEqual(before);spy.mockRestore();
  });
});

describe('7B scheduler and teaching',()=>{
  it('ST-07: first failure stays; explicit skip advances the current node',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);const before=app.store.states(m.courseId).find(s=>s.nodeId==='A')!;
    expect(await app.execute({type:'node.skip',courseId:m.courseId,nodeId:'A',expectedRevision:before.revision})).toMatchObject({ok:false});
    await command(app,{type:'node.skip',courseId:m.courseId,nodeId:'A',expectedRevision:before.revision,confirm:true});expect((await query(app,{type:'progress.get',courseId:m.courseId})).progress.currentNodeId).toBe('B');expect(app.store.states(m.courseId)[0]).toMatchObject({status:'已跳过'});
  });
  it('RT-17 FLOW-06: saving during old generation neither waits nor aborts; old report conflicts',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);const t=(await command(app,{type:'session.open-teacher',courseId:m.courseId,nodeId:'A'})).session;
    let started!:()=>void,release!:()=>void;const start=new Promise<void>(r=>started=r),gate=new Promise<void>(r=>release=r);const abort=vi.spyOn(app.runtime,'stop');const sendSpy=vi.spyOn(app.runtime,'send').mockImplementation(async()=>{started();await gate;return 'old-version';});
    await command(app,{type:'message.send',sessionId:t.id,text:'old'});await start;const v=canvas();v.nodes[0].goal='changed';await command(app,{type:'route.save-formal',courseId:m.courseId,expectedVersion:1,canvas:v,choices:{A:'keep'}});expect(abort).not.toHaveBeenCalled();expect(app.store.sessions().find(s=>s.view.id===t.id)?.view.routeVersion).toBe(1);release();await app.scheduler.idle();sendSpy.mockRestore();await command(app,{type:'session.finish',sessionId:t.id});await app.scheduler.idle();expect(app.scheduler.list().at(-1)?.status).toBe('failed');expect(app.store.reports(m.courseId)).toHaveLength(0);
  });
  it('model selection snapshot: running/queued retain submission model; later tasks use changed model',async()=>{
    const {app}=await setup(),m=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
    await app.scheduler.stop(m.id);const old={provider:'deepseek',model:'deepseek-chat'},next={provider:'deepseek',model:'deepseek-reasoner'};
    app.store.put('settings','global','',{theme:'system',revision:0,concurrency:2,model:old});const a=await command(app,{type:'message.send',sessionId:m.id,text:'queued-before'});app.store.put('settings','global','',{theme:'system',revision:1,concurrency:2,model:next});const b=await command(app,{type:'message.send',sessionId:m.id,text:'queued-after'});
    expect(a.model).toEqual(old);expect(b.model).toEqual(next);const selected=vi.spyOn(app.runtime,'select');app.scheduler.resume(m.id);await app.scheduler.idle();expect(selected.mock.calls.map(c=>c[1])).toEqual([old,next]);
  });
  it('FLOW-02/03 ST-06/08/10: real SDK reports auto-review; failed relearning never rewinds',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);await formal(app,m.courseId);learned(app,m.courseId);
    const t=(await command(app,{type:'session.open-teacher',courseId:m.courseId,nodeId:'A'})).session;await send(app,t.id,'开始');await send(app,t.id,'999');
    await command(app,{type:'session.finish',sessionId:t.id});await app.scheduler.idle();
    expect(app.store.reports(m.courseId)[0].status).toBe('merged');expect(app.store.states(m.courseId).find(s=>s.nodeId==='A')).toMatchObject({status:'已完成'});expect((await query(app,{type:'progress.get',courseId:m.courseId})).progress.currentNodeId).toBe('C');
  });
  it('RUN-01/02/03/04/05/09/10: bounded concurrency, FIFO edits, stop pauses, explicit resume',async()=>{
    const {app}=await setup();let count=0,max=0;const releases=new Map<string,()=>void>();const calls:string[]=[];
    const s=new RunScheduler(app.store,async t=>{calls.push(String(t.command.text));max=Math.max(max,++count);await new Promise<void>(r=>releases.set(t.id,r));count--;return {ok:true};},async id=>{for(const t of s.list().filter(t=>t.sessionId===id&&t.status==='stopped'))releases.get(t.id)?.();},()=>{});
    const a=s.enqueue('a','demo',{type:'message.send',text:'one'}),b=s.enqueue('b','demo',{type:'message.send',text:'two'}),c=s.enqueue('c','demo',{type:'message.send',text:'three'}),d=s.enqueue('a','demo',{type:'message.send',text:'four'});
    await new Promise<void>(r=>queueMicrotask(r));expect(max).toBe(2);expect(calls).toEqual(['one','two']);s.edit(d.id,1,'edited');await s.stop('a');expect(s.list().find(t=>t.id===d.id)?.status).toBe('paused');
    releases.get(b.id)!();await new Promise(r=>setImmediate(r));expect(calls).toContain('three');releases.get(c.id)!();await s.idle();expect(calls).not.toContain('edited');s.resume('a');await new Promise(r=>setImmediate(r));expect(calls.at(-1)).toBe('edited');releases.get(d.id)!();await s.idle();expect(max).toBe(2);expect(()=>s.setLimit(0)).toThrow();await s.dispose();
  });
  it('RUN-06/07: provider failure retains streamed partial and pauses next message',async()=>{
    const {app}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
    vi.spyOn(app.runtime,'send').mockImplementation(async(_id,_text,emit)=>{emit({type:'text',delta:'半截内容'});throw new Error('failure');});
    await command(app,{type:'message.send',sessionId:main.id,text:'first'});await command(app,{type:'message.send',sessionId:main.id,text:'second'});await app.scheduler.idle();
    expect((await query(app,{type:'conversation.get',sessionId:main.id})).messages.at(-1).text).toBe('半截内容');expect(app.scheduler.list().map(t=>t.status)).toEqual(['failed','paused']);
  });
  it('RUN-11: queued tasks remain paused after backend reconstruction, never auto-send',async()=>{
    const {app,root}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;await app.scheduler.stop(main.id);await command(app,{type:'message.send',sessionId:main.id,text:'not-sent'});await app.dispose();const next=new TeachingBackend(join(root,'data'));apps.push(next);await next.scheduler.idle();expect(next.scheduler.list()[0].status).toBe('paused');expect((await query(next,{type:'conversation.get',sessionId:main.id})).messages).toHaveLength(0);
  });
});

describe('7C file/settings/deletion',()=>{
  it('DEL-02/08: deleting the seeded demo remains deleted after restart',async()=>{
    const {app,root}=await setup();await command(app,{type:'teaching.delete',courseId:'demo',confirm:true});await app.dispose();const next=new TeachingBackend(join(root,'data'));apps.push(next);expect(next.store.course('demo')).toBeUndefined();expect(await next.query({type:'course.get',courseId:'demo'})).toMatchObject({ok:false});
  });
  it('DEL-05: even a provider ignoring cancellation cannot write after successful deletion',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);let started!:()=>void,release!:()=>void;const start=new Promise<void>(r=>started=r),gate=new Promise<void>(r=>release=r);const entry=(app.runtime as any).sessions.get(m.id);const manager=entry.session.sessionManager;
    vi.spyOn(app.runtime,'send').mockImplementation(async(_id,_text,emit)=>{started();await gate;emit({type:'text',delta:'LATE_IGNORE_ABORT'});return 'LATE_IGNORE_ABORT';});vi.spyOn(app.runtime,'stop').mockResolvedValue();
    await command(app,{type:'message.send',sessionId:m.id,text:'inflight'});await start;await command(app,{type:'teaching.delete',courseId:m.courseId,confirm:true});expect(()=>manager.appendCustomEntry('late',{})).toThrow('retired');release();await app.scheduler.idle();expect(app.store.sessions().some(s=>s.view.courseId===m.courseId)).toBe(false);expect(JSON.stringify(await app.query({type:'backend.state'}))).not.toContain('LATE_IGNORE_ABORT');const dataRoot=app.dataRoot;await app.dispose();const next=new TeachingBackend(dataRoot);apps.push(next);expect(next.store.course(m.courseId)).toBeUndefined();expect(await next.query({type:'conversation.get',sessionId:m.id})).toMatchObject({ok:false});
  });
  it('DEL-07: forged reference to shared workspace file is rejected without deleting source data',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);const file=join(workspace,'keep.jsonl');await writeFile(file,'KEEP');const record=app.store.sessions().find(s=>s.view.id===m.id)!;expect(()=>app.store.saveSession({...record,reference:{sessionId:'forged',file}})).toThrow();const tamper=new Database(join(app.dataRoot,'teaching.sqlite'));tamper.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify({...record,reference:{sessionId:'forged',file}}),m.id);tamper.close();expect(await app.execute({type:'teaching.delete',courseId:m.courseId,confirm:true})).toMatchObject({ok:false,error:{code:'FORBIDDEN'}});expect(await readFile(file,'utf8')).toBe('KEEP');
  });
  it('RUN-13: same request replays one task but identical text with a new request remains a new message',async()=>{
    const {app}=await setup(),m=(await command(app,{type:'session.open-main',courseId:'demo'})).session;await app.scheduler.stop(m.id);const request={type:'message.send',sessionId:m.id,text:'identical',requestId:'one'};const a=await command(app,request),b=await command(app,{requestId:'one',text:'identical',sessionId:m.id,type:'message.send'});expect(a.id).toBe(b.id);await command(app,{...request,requestId:'two'});expect(app.scheduler.list()).toHaveLength(2);const spy=vi.spyOn(app.runtime,'send');app.scheduler.resume(m.id);await app.scheduler.idle();expect(spy).toHaveBeenCalledTimes(2);expect((await query(app,{type:'conversation.get',sessionId:m.id})).messages.filter((message:any)=>message.role==='user')).toHaveLength(2);
  });
  it('DEL-04/05: deleting in-flight work waits only for cancellation, blocks late writes and cleans receipts',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);let started!:()=>void,release!:()=>void;const start=new Promise<void>(r=>started=r),gate=new Promise<void>(r=>release=r);
    vi.spyOn(app.runtime,'send').mockImplementation(async(_id,_text,emit)=>{started();await gate;emit({type:'text',delta:'LATE_SECRET_TEXT'});return 'LATE_SECRET_TEXT';});vi.spyOn(app.runtime,'stop').mockImplementation(async()=>release());
    await command(app,{type:'message.send',sessionId:m.id,text:'private-message',requestId:'delete-me'});await start;await command(app,{type:'teaching.delete',courseId:m.courseId,confirm:true});expect(app.store.sessions().some(s=>s.view.courseId===m.courseId)).toBe(false);expect(JSON.stringify(app.store.objects('receipt'))).not.toContain('private-message');expect(JSON.stringify(await app.query({type:'backend.state'}))).not.toContain('LATE_SECRET_TEXT');expect(await app.execute({type:'message.send',sessionId:m.id,text:'revive'})).toMatchObject({ok:false});
  });
  it('BASE-03: injected migration failure rolls back schema and old data instead of resetting database',async()=>{
    const {app,root}=await setup();await app.dispose();const file=join(root,'data','teaching.sqlite'),db=new Database(file);db.exec('DROP TABLE backend_objects;PRAGMA user_version=2;');db.close();const original=Database.prototype.exec;
    const spy=vi.spyOn(Database.prototype,'exec').mockImplementation(function(this:Database.Database,sql:string){const result=original.call(this,sql);if(sql.includes('CREATE TABLE IF NOT EXISTS backend_objects'))throw new Error('migration fault');return result;});
    expect(()=>new TeachingBackend(join(root,'data'))).toThrow('migration fault');spy.mockRestore();const check=new Database(file);try{expect(check.pragma('user_version',{simple:true})).toBe(2);expect(check.prepare('SELECT count(*) AS n FROM courses').get()).toMatchObject({n:1});expect(check.prepare("SELECT name FROM sqlite_master WHERE name='backend_objects'").get()).toBeUndefined();}finally{check.close();}
  });
  it('SET-05: binding the project parent does not expose internal auth through preview or file grants',async()=>{
    const {app,root}=await setup(),m=await teaching(app,root);await command(app,{type:'settings.update',expectedRevision:0,patch:{},apiKey:'TEST_ONLY_SECRET'});const path=join(root,'data','pi','auth.json');expect(await app.query({type:'file.preview',courseId:m.courseId,path})).toMatchObject({ok:false,error:{code:'FORBIDDEN'}});expect(await app.execute({type:'file.authorize',sessionId:m.id,path,confirm:true})).toMatchObject({ok:false,error:{code:'FORBIDDEN'}});
  });
  it('ST-09 RUN-11 WEB-04: a real new Node process retains data but has a new runtime identity and paused queue',async()=>{
    const {app,root,workspace}=await setup(),m=await teaching(app,workspace);await send(app,m.id,'学习 Python 循环基础');await app.scheduler.stop(m.id);await command(app,{type:'message.send',sessionId:m.id,text:'NOT_SENT'});const previous=app.instanceId;await app.dispose();
    const output=await new Promise<string>((resolveOutput,reject)=>{const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/backend-recovery.ts',import.meta.url)),join(root,'data'),m.id,m.courseId],{windowsHide:true,stdio:'pipe'});let out='',err='';const timeout=setTimeout(()=>{child.kill();reject(new Error('child timeout'));},20000);child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);child.once('error',reject);child.once('close',code=>{clearTimeout(timeout);if(code)reject(new Error(err));else resolveOutput(out);});child.stdin.end();});
    const result=JSON.parse(output);expect(result.instanceId).not.toBe(previous);expect(result.course.title).toBe('中文教学名称');expect(result.conversation.data.messages).toHaveLength(2);expect(result.tasks.at(-1).status).toBe('paused');
  });
  it('FILE-01..06: preview not permission in strict mode; external per-session grants survive restart and revoke',async()=>{
    const {app,root,workspace}=await setup(),m=await teaching(app,workspace);await command(app,{type:'settings.update',expectedRevision:0,patch:{permissionMode:'strict'}});await writeFile(join(workspace,'a.md'),'中文 ONLY_T1_FILE');const outside=join(root,'outside.txt');await writeFile(outside,'external');
    expect((await query(app,{type:'file.preview',courseId:m.courseId,path:'a.md'})).mime).toBe('text/plain');expect(await app.query({type:'file.read',sessionId:m.id,path:'a.md'})).toMatchObject({ok:false});
    expect(await app.execute({type:'file.authorize',sessionId:m.id,path:outside,confirm:true})).toMatchObject({ok:false});await command(app,{type:'file.authorize',sessionId:m.id,path:outside,confirmExternal:true,confirm:true});expect((await query(app,{type:'file.read',sessionId:m.id,path:outside})).text).toBe('external');
    const side=(await command(app,{type:'session.open-side',sourceSessionId:m.id})).session;expect(await app.query({type:'file.read',sessionId:side.id,path:outside})).toMatchObject({ok:false});await app.dispose();const next=new TeachingBackend(join(root,'data'));apps.push(next);expect((await query(next,{type:'file.read',sessionId:m.id,path:outside})).text).toBe('external');await command(next,{type:'file.revoke',sessionId:m.id,path:outside});expect(await next.query({type:'file.read',sessionId:m.id,path:outside})).toMatchObject({ok:false});
  });
  it('FILE-08: actual junction target outside workspace is not previewable or implicitly granted',async()=>{
    const {app,root,workspace}=await setup(),m=await teaching(app,workspace);const outside=join(root,'external');await mkdir(outside);await writeFile(join(outside,'s.txt'),'secret');await symlink(outside,join(workspace,'link'),'junction');
    expect(await app.query({type:'file.preview',courseId:m.courseId,path:'link/s.txt'})).toMatchObject({ok:false,error:{code:'FORBIDDEN'}});expect(await app.execute({type:'file.authorize',sessionId:m.id,path:'link/s.txt',confirm:true})).toMatchObject({ok:false,error:{code:'FORBIDDEN'}});
  });
  it('FILE-10/11: PDF known text, blank PDF limitation, image never treated as text',async()=>{
    const {root}=await setup();const pdf=(text:string)=>{const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];const stream=`BT /F1 12 Tf 30 200 Td (${text}) Tj ET`;objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);let out='%PDF-1.4\n';const offsets=[0];for(const [i,o] of objects.entries()){offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${o}\nendobj\n`;}const start=Buffer.byteLength(out);out+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;return out;};
    const file=join(root,'known.pdf');await writeFile(file,pdf('KNOWN_PDF_TEXT'));expect((await extract(file)).text).toContain('KNOWN_PDF_TEXT');await writeFile(file,pdf(''));await expect(extract(file)).rejects.toThrow();const image=join(root,'image.png');await writeFile(image,Buffer.from([0,1,2]));await expect(extract(image)).rejects.toThrow();
  });
  it('SET-01/02/05: fake key local only, settings persist, queries and receipts never expose key',async()=>{
    const {app,root}=await setup();const key='TEST_ONLY_NOT_A_REAL_SECRET';await command(app,{type:'settings.update',expectedRevision:0,patch:{theme:'dark',concurrency:3},apiKey:key,requestId:'key-save'});
    const view=await query(app,{type:'settings.get'});expect(view).toMatchObject({theme:'dark',concurrency:3,keyConfigured:true});expect(JSON.stringify(view)).not.toContain(key);expect(JSON.stringify(app.store.objects('receipt'))).not.toContain(key);await app.dispose();const next=new TeachingBackend(join(root,'data'));apps.push(next);expect(await query(next,{type:'settings.get'})).toMatchObject({theme:'dark',concurrency:3,keyConfigured:true});
  });
  it('DEL-01/02/07/08: exact side/course deletion keeps shared workspace and other teaching',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace),other=await teaching(app,workspace);const file=join(workspace,'sentinel.txt');await writeFile(file,'KEEP');const side=(await command(app,{type:'session.open-side',sourceSessionId:m.id})).session;await send(app,side.id,'side-history');const ref=app.store.sessions().find(s=>s.view.id===side.id)!.reference!;
    await command(app,{type:'side.delete',sessionId:side.id,confirm:true});await expect(access(join(app.dataRoot,ref.file))).rejects.toThrow();expect(await app.query({type:'conversation.get',sessionId:side.id})).toMatchObject({ok:false});expect(await app.execute({type:'session.resume',sessionId:side.id})).toMatchObject({ok:false});
    await command(app,{type:'teaching.delete',courseId:m.courseId,confirm:true});expect(app.store.course(m.courseId)).toBeUndefined();expect(app.store.course(other.courseId)).toBeDefined();expect(await readFile(file,'utf8')).toBe('KEEP');await command(app,{type:'teaching.delete',courseId:m.courseId,confirm:true});
  });
  it('DEL-06: file cleanup failure is incomplete, blocked, and explicitly retryable',async()=>{
    const {app,workspace}=await setup(),m=await teaching(app,workspace);const original=app.core.forget.bind(app.core);vi.spyOn(app.core,'forget').mockRejectedValueOnce(new Error('fault'));
    expect(await app.execute({type:'teaching.delete',courseId:m.courseId,confirm:true})).toMatchObject({ok:false});expect(app.store.object('deleting',m.courseId)).toMatchObject({status:'failed'});expect(await app.execute({type:'message.send',sessionId:m.id,text:'no'})).toMatchObject({ok:false});vi.spyOn(app.core,'forget').mockImplementation(original);await command(app,{type:'teaching.delete',courseId:m.courseId,confirm:true});
  });
  it('BASE-02: schema2 migration keeps identities and messages across two reopenings',async()=>{
    const {app,root}=await setup();const m=(await command(app,{type:'session.open-main',courseId:'demo'})).session;await send(app,m.id,'persist');await app.dispose();const db=new Database(join(root,'data','teaching.sqlite'));db.exec('DROP TABLE backend_objects; PRAGMA user_version=2;');db.close();for(let i=0;i<2;i++){const next=new TeachingBackend(join(root,'data'));apps.push(next);expect((await query(next,{type:'conversation.get',sessionId:m.id})).messages).toHaveLength(2);await next.dispose();}
  });
});

describe('7D actual HTTP',()=>{
  it('WEB-01/05/06 SET-06: authenticated transport, origin rejection, persistent operation deduplication',async()=>{
    const {app,workspace}=await setup(),server=await startBackendServer(app);try{
      const post=(path:string,body:unknown,extra:Record<string,string>={})=>fetch(server.url+path,{method:'POST',headers:{Authorization:`Bearer ${server.token}`,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
      expect((await fetch(server.url+'/api/query',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status).toBe(403);
      expect((await post('/api/query',{type:'settings.get'},{Origin:'https://evil.invalid'})).status).toBe(403);
      const request={type:'teaching.create',title:'Web',workspace,requestId:'same'};const first=await(await post('/api/command',request)).json(),second=await(await post('/api/command',request)).json();expect(first).toEqual(second);expect(app.store.courses().filter(c=>c.title==='Web')).toHaveLength(1);
      expect(await(await post('/api/command',{...request,title:'different'})).json()).toMatchObject({ok:false,error:{code:'CONFLICT'}});
    }finally{await server.close();}
  });
  it('WEB-02/03/04: SSE snapshots reconnect with stable process identity, no repeated model task',async()=>{
    const {app}=await setup(),server=await startBackendServer(app);try{const controller=new AbortController();const response=await fetch(server.url+'/api/events?after=0',{headers:{Authorization:`Bearer ${server.token}`},signal:controller.signal});const reader=response.body!.getReader();const first=new TextDecoder().decode((await reader.read()).value);expect(first).toContain(app.instanceId);controller.abort();const before=app.scheduler.list().length;const state:any=await app.query({type:'backend.state',after:0});expect(state.data.instanceId).toBe(app.instanceId);expect(app.scheduler.list().length).toBe(before);}finally{await server.close();}
  });
});


describe('会话右键操作后端',()=>{
  it('重命名和置顶适用三种角色，运行后和重启后保留，不改节点名称和编号',async()=>{
    const {app,root}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
    const teacher=(await command(app,{type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
    const side=(await command(app,{type:'session.open-side',sourceSessionId:main.id})).session;
    for(const session of [main,teacher,side]){
      const before=app.store.sessions().find(s=>s.view.id===session.id)!;
      await command(app,{type:'session.rename',sessionId:session.id,name:`  自定义 ${session.role}  `});
      await command(app,{type:'session.pin',sessionId:session.id,pinned:true});await send(app,session.id,'保留名称');
      const view=(await query(app,{type:'conversation.get',sessionId:session.id})).session;
      expect(view.customName).toBe(`自定义 ${session.role}`);expect(view.pinned).toBe(true);expect(view.displayNumber).toBe(before.view.displayNumber);expect(view.nodeTitle).toBe(before.view.nodeTitle);
    }
    expect(await app.execute({type:'session.rename',sessionId:teacher.id,name:'  '})).toMatchObject({ok:false});
    expect(app.store.route('demo')!.nodes[0].title).toBe('循环求和');
    await app.dispose();const reopened=new TeachingBackend(join(root,'data'));apps.push(reopened);
    const list=(await query(reopened,{type:'session.list',courseId:'demo'})).sessions;expect(list).toHaveLength(3);expect(list.every((s:any)=>s.pinned&&s.customName)).toBe(true);
    await command(reopened,{type:'session.pin',sessionId:teacher.id,pinned:false});expect((await query(reopened,{type:'conversation.get',sessionId:teacher.id})).session.pinned).toBe(false);
  });
  it('删除已审查 teacher 清理完整历史和文件，保留报告、证据、状态、新 teacher 的交接和独立侧聊',async()=>{
    const {app,root}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
    const teacher=(await command(app,{type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
    await send(app,teacher.id,'开始练习');await send(app,teacher.id,'6');await command(app,{type:'session.finish',sessionId:teacher.id});await app.scheduler.idle();
    const report=app.store.reports('demo')[0];expect(report.status).toBe('merged');
    const state=app.store.states('demo'),evidence=app.store.evidence('demo'),original=app.store.sessions().find(s=>s.view.id===teacher.id)!;
    const side=(await command(app,{type:'session.open-side',sourceSessionId:teacher.id})).session;
    expect(app.store.conversation(teacher.id).length).toBeGreaterThan(0);
    await command(app,{type:'session.delete',sessionId:teacher.id,confirm:true});
    expect(app.store.reports('demo')).toEqual([report]);expect(app.store.states('demo')).toEqual(state);expect(app.store.evidence('demo')).toEqual(evidence);
    expect(app.store.conversation(teacher.id)).toEqual([]);await expect(access(join(app.dataRoot,original.reference!.file))).rejects.toThrow();
    expect(app.store.sessions().find(s=>s.view.id===teacher.id)!.reference).toBeUndefined();
    expect(app.store.objects('task').some((t:any)=>t.sessionId===teacher.id)).toBe(false);
    const snapshot=app.store.object<Array<{entryId:string;role:string;text:string}>>('report-evidence',teacher.id)!;
    for(const criterion of report.payload.criteria)for(const ref of criterion.evidence)expect(snapshot.find(e=>e.entryId===ref.entryId)?.text).toContain(ref.quote);
    expect(await app.query({type:'conversation.get',sessionId:teacher.id})).toMatchObject({ok:false});
    expect(await app.core.execute({type:'session.open-side',sourceSessionId:teacher.id})).toMatchObject({ok:false});
    expect((await query(app,{type:'conversation.get',sessionId:side.id})).session.sourceDeleted).toBe(true);expect((await send(app,side.id,'继续讨论')).status).toBe('succeeded');
    const route=app.store.route('demo')!;app.store.saveRoute({...route,nodes:[...route.nodes,{id:'next',title:'下一个节点',goal:'继续练习',criteria:['正确计算 sum(range(4)) 的结果']}]});
    app.store.setState('demo',{nodeId:'next',status:'未开始',revision:0});
    const preparation=await query(app,{type:'teacher.prepare',courseId:'demo',nodeId:'next'});
    const next=(await command(app,{type:'session.open-teacher',courseId:'demo',nodeId:'next',selection:{fingerprint:preparation.fingerprint,reports:{loop:report.id}}})).session;
    expect(app.store.sessions().find(s=>s.view.id===next.id)!.learningHistory![0].report).toEqual(report);
    await app.dispose();const reopened=new TeachingBackend(join(root,'data'));apps.push(reopened);
    expect((await query(reopened,{type:'session.list',courseId:'demo'})).sessions.some((s:any)=>s.id===teacher.id)).toBe(false);
    expect(await reopened.execute({type:'message.send',sessionId:teacher.id,text:'不能恢复'})).toMatchObject({ok:false});
    expect(await reopened.core.execute({type:'session.resume',sessionId:teacher.id})).toMatchObject({ok:false});
    expect(reopened.store.reports('demo')).toEqual([report]);await command(reopened,{type:'session.delete',sessionId:teacher.id,confirm:true});
    expect((await query(reopened,{type:'conversation.get',sessionId:main.id})).session.id).toBe(main.id);
  });
  it('待审报告阻止删除 teacher 和 main；失败后可重试且不遗失证据',async()=>{
    const {app}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
    const teacher=(await command(app,{type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
    await send(app,teacher.id,'开始练习');await send(app,teacher.id,'6');await command(app,{type:'session.finish',sessionId:teacher.id});await app.scheduler.idle();
    const report=app.store.reports('demo')[0];app.store.saveReport({...report,status:'pending'});
    for(const id of [main.id,teacher.id])expect(await app.execute({type:'session.delete',sessionId:id,confirm:true})).toMatchObject({ok:false,error:{code:'CONFLICT'}});
    expect(app.store.conversation(teacher.id).length).toBeGreaterThan(0);expect(app.store.object('deleting',teacher.id)).toBeUndefined();
    app.store.saveReport(report);const forget=vi.spyOn(app.core,'forget').mockRejectedValueOnce(new Error('fixture close failure'));
    expect(await app.execute({type:'session.delete',sessionId:teacher.id,confirm:true})).toMatchObject({ok:false});expect(app.store.object('report-evidence',teacher.id)).toBeDefined();
    forget.mockRestore();await command(app,{type:'session.delete',sessionId:teacher.id,confirm:true});expect(app.store.reports('demo')).toEqual([report]);
  });
  it('删除 main 保留课程初始化和已派生侧聊，可打开新的 main',async()=>{
    const {app,workspace,root}=await setup();const main=await teaching(app,workspace);
    await command(app,{type:'course.clarify',courseId:main.courseId,expectedRevision:1,fields:{goal:'持久目标',basis:'持久基础',depth:'持久深度'}});
    const plan=app.store.planning(main.courseId),course=app.store.course(main.courseId),route=app.store.route(main.courseId);
    const side=(await command(app,{type:'session.open-side',sourceSessionId:main.id})).session;
    await command(app,{type:'session.delete',sessionId:main.id,confirm:true});
    expect(app.store.planning(main.courseId)).toEqual(plan);expect(app.store.course(main.courseId)).toEqual(course);expect(app.store.route(main.courseId)).toEqual(route);
    expect((await query(app,{type:'conversation.get',sessionId:side.id})).session.sourceDeleted).toBe(true);
    const replacement=(await command(app,{type:'session.open-main',courseId:main.courseId})).session;
    expect(replacement.id).not.toBe(main.id);expect(app.store.sessions().find(s=>s.view.id===replacement.id)!.spec.course).toMatchObject({goal:'持久目标',basis:'持久基础',depth:'持久深度'});
    await app.dispose();const reopened=new TeachingBackend(join(root,'data'));apps.push(reopened);
    expect((await query(reopened,{type:'session.list',courseId:main.courseId})).sessions.map((s:any)=>s.id)).toEqual([side.id,replacement.id]);
  });
});


it('单独删除正在运行的 main，同样阻止忽略取消后的迟到写入及消息排队',async()=>{
  const {app}=await setup();const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
  let start!:()=>void,release!:()=>void;const started=new Promise<void>(resolve=>{start=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
  const manager=(app.runtime as any).sessions.get(main.id).session.sessionManager;
  vi.spyOn(app.runtime,'send').mockImplementation(async(_id,_text,emit)=>{start();await gate;emit({type:'text',delta:'SINGLE_DELETE_LATE_TEXT'});return 'SINGLE_DELETE_LATE_TEXT';});vi.spyOn(app.runtime,'stop').mockResolvedValue();
  try{
    await command(app,{type:'message.send',sessionId:main.id,text:'正在执行'});await started;
    await command(app,{type:'message.send',sessionId:main.id,text:'排队消息'});
    await command(app,{type:'session.delete',sessionId:main.id,confirm:true});
    expect(()=>manager.appendCustomEntry('late',{})).toThrow('retired');
    expect(await app.execute({type:'message.send',sessionId:main.id,text:'禁止重开'})).toMatchObject({ok:false});
  }finally{release();await app.scheduler.idle();}
  expect(app.store.conversation(main.id)).toEqual([]);expect(app.store.objects('task').some((t:any)=>t.sessionId===main.id)).toBe(false);
  expect(JSON.stringify(await app.query({type:'backend.state'}))).not.toContain('SINGLE_DELETE_LATE_TEXT');
});

describe('报告排审补偿、证据归档和 Agent 提案', () => {
  it('报告已落库后收尾失败仍排审，重试 finish 不会重复排入审查', async () => {
    const { app } = await setup();
    await command(app, { type: 'session.open-main', courseId: 'demo' });
    const { session: teacher } = await command(app, { type: 'session.open-teacher', courseId: 'demo', nodeId: 'loop' });
    await send(app, teacher.id, '开始练习');
    await send(app, teacher.id, '6');
    const original = app.runtime.send.bind(app.runtime);
    const injected = vi.spyOn(app.runtime, 'send').mockImplementation(async (...args) => {
      const text = await original(...args);
      if (args[3]?.mode === 'finish') {
        expect(app.store.reports('demo')).toMatchObject([{ status: 'pending' }]);
        throw new ApplicationError('RUNTIME_ERROR', '提交后模型收尾超时。');
      }
      return text;
    });

    const finish = await command(app, { type: 'session.finish', sessionId: teacher.id });
    await app.scheduler.idle();
    expect(app.scheduler.list().find(task => task.id === finish.id)).toMatchObject({
      status: 'failed', result: { ok: false, error: { message: expect.stringContaining('提交后模型收尾超时') } },
    });
    const [report] = app.store.reports('demo');
    expect(report.status).toBe('merged');
    const reviews = () => app.scheduler.list().filter(task => task.command.type === 'report.review' && task.command.reportId === report.id);
    expect(reviews()).toHaveLength(1);

    await command(app, { type: 'queue.resume', sessionId: teacher.id });
    await command(app, { type: 'task.retry', taskId: finish.id, confirm: true });
    await app.scheduler.idle();
    expect(injected.mock.calls.filter(call => call[3]?.mode === 'finish')).toHaveLength(1);
    expect(reviews()).toHaveLength(1);
    expect(app.store.reports('demo')).toHaveLength(1);
  });


  it('重启发现已保存报告与中断的 finish 时补排一次审查', async () => {
    const { app, root } = await setup();
    await command(app, { type: 'session.open-main', courseId: 'demo' });
    const { session: teacher } = await command(app, { type: 'session.open-teacher', courseId: 'demo', nodeId: 'loop' });
    await send(app, teacher.id, '开始练习');
    await send(app, teacher.id, '6');
    expect(await app.core.execute({ type: 'session.finish', sessionId: teacher.id })).toMatchObject({ ok: true });
    const [report] = app.store.reports('demo');
    expect(report.status).toBe('pending');
    const finish: Task = { id: 'interrupted-finish', sessionId: teacher.id, courseId: 'demo', revision: 2,
      command: { type: 'session.finish', sessionId: teacher.id }, status: 'running' };
    app.store.put('task', finish.id, 'demo', finish);
    await app.dispose();

    const reopened = new TeachingBackend(join(root, 'data'));
    apps.push(reopened);
    await vi.waitFor(() => expect(reopened.scheduler.list().filter(task => task.command.type === 'report.review')).toHaveLength(1));
    await reopened.scheduler.idle();
    expect(reopened.scheduler.list().find(task => task.id === finish.id)?.status).toBe('interrupted');
    expect(reopened.store.report(report.id)?.status).toBe('merged');
  });

  it('删除已审会话时归档概念评估和未接纳补录提案的独有引文', async () => {
    const { app } = await setup();
    await command(app, { type: 'session.open-main', courseId: 'demo' });
    const { session: teacher } = await command(app, { type: 'session.open-teacher', courseId: 'demo', nodeId: 'loop' });
    await send(app, teacher.id, '单独的概念证据：range 的右端点不包含在内');
    await send(app, teacher.id, '单独的提案证据：步长控制相邻值的差');
    await send(app, teacher.id, '6');
    await command(app, { type: 'session.finish', sessionId: teacher.id });
    await app.scheduler.idle();
    const [report] = app.store.reports('demo');
    expect(report.status).toBe('merged');
    const file = app.store.sessions().find(record => record.view.id === teacher.id)!.reference!.file;
    const entries = (await readFile(join(app.dataRoot, file), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as { id: string; message?: { role?: string; content?: unknown } });
    const conceptEntry = entries.find(entry => entry.message?.role === 'user' && JSON.stringify(entry.message.content).includes('单独的概念证据'))!;
    const ref = { entryId: conceptEntry.id, quote: 'range 的右端点不包含在内' };
    expect(report.payload.criteria.flatMap(item => item.evidence)).not.toContainEqual(ref);
    report.payload.conceptAssessments = [{ conceptId: 'range', outcome: 'fragile', note: '解释了边界', evidence: [ref] }];
    const proposalEntry = entries.find(entry => entry.message?.role === 'user' && JSON.stringify(entry.message.content).includes('单独的提案证据'))!;
    const proposalRef = { entryId: proposalEntry.id, quote: '步长控制相邻值的差' };
    const proposal: ProposedConceptRecord = {
      id: 'step', name: '步长', scopeNote: '等差数列相邻元素间隔',
      relations: [{ targetConceptId: 'range', direction: 'extends_target' }],
      reason: '其他循环还会使用步长', note: '已能解释含义', evidence: [proposalRef], outcome: 'fragile',
      facts: {
        tested: true, answeredCorrectly: true, neededScaffolding: false,
        independentTransferPassed: false, hasResidualConfusion: false, priorConceptRegressed: false,
      },
    };
    report.payload.proposedConcepts = [proposal];
    report.acceptedProposedConceptIds = [];
    app.store.saveReport(report);

    await command(app, { type: 'session.delete', sessionId: teacher.id, confirm: true });
    expect(app.store.object('report-evidence', teacher.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ entryId: ref.entryId, role: 'user', text: expect.stringContaining(ref.quote), turn: 1 }),
      expect.objectContaining({ entryId: proposalRef.entryId, role: 'user', text: expect.stringContaining(proposalRef.quote), turn: 2 }),
    ]));
  });

  it('Agent 提案按边序验证概念先修、节点和引用，手动草案可保存断链', async () => {
    const { app, workspace } = await setup();
    const main = await teaching(app, workspace);
    const value = canvas(['A', 'B']);
    value.concepts = ['base', 'next'].map(id => ({ id, name: id, scopeNote: id }));
    value.conceptRelations = [{ from: 'next', to: 'base', type: 'requires' }];
    value.nodes[0].conceptIds = ['base'];
    value.nodes[1].conceptIds = ['next'];
    value.nodes.reverse();
    app.revisions.save(main.courseId, 'draft', 0, { ...value, edges: [] });
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, { ...value, edges: [] })).toThrow(/edges.*断链/);
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, { ...value, edges: [{ from: 'x', to: 'B' }] })).toThrow(/edges\[0\]\.from.*x/);
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, { ...value, nodes: [value.nodes[0], value.nodes[0]] })).toThrow(/nodes\[1\]\.id.*B/);
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, { ...value, edges: [{ from: 'B', to: 'A' }] })).toThrow(/先修时间倒挂.*next.*base/);
    const orphan = structuredClone(value);
    delete orphan.nodes[1].conceptIds;
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, orphan)).toThrow(/conceptRelations\[0\]\.to.*base.*未分配/);
    const fabricated = structuredClone(value);
    fabricated.nodes[0].referenceQuotes = ['伪造的资料'];
    expect(() => app.revisions.propose(main.courseId, 'draft', 1, fabricated)).toThrow(/nodes\[0\].*B.*referenceQuotes\[0\]/);
    expect(app.revisions.get(main.courseId, 'draft')?.revision).toBe(1);
    expect(app.revisions.propose(main.courseId, 'draft', 1, value).revision).toBe(2);
  });

  it('文件工具仅为可授权的普通文件生成授权卡', async () => {
    const { app, root, workspace } = await setup();
    const main = await teaching(app, workspace);
    const privateFile = join(root, 'data', 'pi', 'auth.json');
    const outside = join(root, 'outside.txt');
    await mkdir(dirname(privateFile), { recursive: true });
    await writeFile(privateFile, '{}');
    await writeFile(outside, '外部教学资料');
    await writeFile(join(workspace, '.env'), 'TEST=secret');
    const bindings = (app as unknown as { bindings(id: string): Partial<RuntimeBindings> }).bindings(main.id);
    await expect(bindings.documents!.info(privateFile)).rejects.toThrow(/认证与密钥|应用内部/);
    await expect(bindings.readFile!('.env')).rejects.toThrow(/认证与密钥/);
    await expect(bindings.readFile!('missing.md')).rejects.toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('missing.md') });
    expect(await query(app, { type: 'card.list', sessionId: main.id })).toEqual([]);
    await expect(bindings.readFile!(outside)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await query(app, { type: 'card.list', sessionId: main.id })).toEqual([
      expect.objectContaining({ type: 'file.authorization', path: outside }),
    ]);
    expect(await app.files.list(main.id)).toMatchObject({ entries: [], truncated: false, note: '目录中没有可列出的资料。' });
    await command(app, { type: 'settings.update', expectedRevision: 0, patch: { permissionMode: 'strict' } });
    await expect(app.files.list(main.id)).rejects.toThrow(/严格模式/);
    const noWorkspace = await command(app, { type: 'session.open-main', courseId: 'demo' });
    await expect(app.files.list(noWorkspace.session.id)).rejects.toThrow(/尚未绑定工作区/);
  });
});
