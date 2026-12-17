import Database from 'better-sqlite3';
import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {resolveSessionReference} from '../../src/adapters/session-paths.ts';
import {SessionManager} from '@earendil-works/pi-coding-agent';

// Explicit one-shot local data operation. No API keys or model requests.
const root=resolve(process.env.TEACHER_DATA_ROOT??'.teacher-agent/learning');
const sourceId=process.argv[2],title=process.argv[3];
if(!sourceId||!title)throw new Error('用法：node experiments/course-copy/copy.mjs 课程ID 副本名称 [--apply]');
const apply=process.argv.includes('--apply');
const db=new Database(join(root,'teaching.sqlite'),{readonly:!apply,fileMustExist:true});
db.pragma('foreign_keys=ON');db.pragma('busy_timeout=5000');
const tables=['courses','routes','states','sessions','messages','reports','evidence','changes','planning','route_history','backend_objects'];
const read=()=>Object.fromEntries(tables.map(table=>[table,db.prepare(table==='courses'?'SELECT * FROM courses WHERE id=?':table==='messages'?'SELECT * FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE course_id=?) ORDER BY rowid':`SELECT * FROM ${table} WHERE course_id=? ORDER BY rowid`).all(sourceId)]));
const hash=x=>createHash('sha256').update(typeof x==='string'?x:JSON.stringify(x)).digest('hex');
const snapshot=db.transaction(read)();
if(snapshot.courses.length!==1)throw new Error('来源课程不存在');
if(db.prepare("SELECT 1 FROM courses WHERE json_extract(data,'$.title')=?").get(title))throw new Error('同名副本已存在，拒绝重复复制');
if(snapshot.sessions.some(s=>JSON.parse(s.data).view.status==='running')||snapshot.backend_objects.some(r=>['deleting','deleted'].includes(r.kind)||(r.kind==='task'&&['queued','running','paused'].includes(JSON.parse(r.data).status))))throw new Error('来源存在运行、待发、暂停任务或删除标记，请先结束这些操作');
console.log(JSON.stringify({apply,title,sessions:snapshot.sessions.length,messages:snapshot.messages.length,reports:snapshot.reports.length}));
if(!apply){db.close();process.exit(0);}
const backupDir=join(root,'backups');await mkdir(backupDir,{recursive:true});
const backup=join(backupDir,`before-course-copy-${Date.now()}.sqlite`);await db.backup(backup);
const newCourseId=`teaching-copy-${randomUUID()}`,ids=new Map([[sourceId,newCourseId]]),files=[],emptySessions=new Set();
for(const table of ['sessions','messages','reports','evidence','changes'])for(const row of snapshot[table])ids.set(row.id,randomUUID());
for(const row of snapshot.messages){const m=JSON.parse(row.data);if(m.runId&&!ids.has(m.runId))ids.set(m.runId,randomUUID());}
const allowedObjects=new Set(['card','layout','route-version','session-number','notification','teaching-title']);
for(const row of snapshot.backend_objects.filter(r=>allowedObjects.has(r.kind)&&['card','notification'].includes(r.kind)))ids.set(row.id,randomUUID());
for(const row of snapshot.sessions){const record=JSON.parse(row.data),ref=record.reference;if(!ref)continue;
  const sourcePath=resolveSessionReference(root,ref).path;
  let raw;try{raw=await readFile(sourcePath,'utf8');}catch(error){if(error.code==='ENOENT'&&!snapshot.messages.some(m=>m.session_id===row.id)){emptySessions.add(ids.get(row.id));continue;}throw error;}
  const entries=raw.trimEnd().split('\n').map(line=>JSON.parse(line));
  if(entries[0].type!=='session'||entries[0].id!==ref.sessionId)throw new Error('来源 Pi 身份不匹配');
  const id=randomUUID(),path=join(root,'pi','sessions',`${new Date().toISOString().replaceAll(':','-')}_${id}.jsonl`);
  ids.set(ref.sessionId,id);ids.set(ref.file,resolveSessionReference(root,{sessionId:id,file:path}).reference.file);files.push({source:sourcePath,hash:hash(raw),path,entries,id});
}
function rewrite(value){
  if(Array.isArray(value))return value.map(rewrite);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,rewrite(v)]));
  if(typeof value==='string'){
    if(ids.has(value))return ids.get(value);
    if(value.startsWith(sourceId+':'))return newCourseId+value.slice(sourceId.length);
    if(value.startsWith('[')){try{return JSON.stringify(rewrite(JSON.parse(value)));}catch{}}
  }
  return value;
}
for(const file of files){
  const entries=file.entries.map(entry=>{const result=rewrite(entry);if(entry.type==='custom_message'&&typeof entry.content==='string'){try{result.content=JSON.stringify(rewrite(JSON.parse(entry.content)));}catch{}}return result;});
  // Entry IDs remain local to the transcript, preserving exact report evidence references.
  entries[0].id=file.id;delete entries[0].parentSession;
  await writeFile(file.path,entries.map(e=>JSON.stringify(e)).join('\n')+'\n',{flag:'wx'});
  const manager=SessionManager.open(file.path,join(root,'pi','sessions'),join(root,'pi'));
  if(manager.getSessionId()!==file.id)throw new Error('副本 Pi 文件校验失败');
}
for(const file of files)if(hash(await readFile(file.source,'utf8'))!==file.hash)throw new Error('复制期间来源会话发生变化，未登记副本，请重新操作');
const beforeHash=hash(snapshot),createdAt=new Date().toISOString();
db.transaction(()=>{
  if(hash(read())!==beforeHash)throw new Error('复制期间来源数据库变化，未登记副本');
  for(const table of tables){
    for(const source of snapshot[table]){
      if(table==='backend_objects'&&!allowedObjects.has(source.kind))continue;
      const row=Object.fromEntries(Object.entries(source).map(([k,v])=>[k,k==='data'?JSON.stringify(rewrite(JSON.parse(v))):rewrite(v)]));
      const data=JSON.parse(row.data);
      if(table==='courses')data.title=title;
      if(table==='sessions'){data.view.createdAt=createdAt;delete data.view.lastUsedAt;data.view.interrupted=false;if(emptySessions.has(row.id))delete data.reference;}
      if(table==='backend_objects'&&source.kind==='teaching-title')row.data=JSON.stringify(title);
      else row.data=JSON.stringify(data);
      const columns=Object.keys(row);db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...Object.values(row));
    }
  }
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('副本引用校验失败');
  if(hash(read())!==beforeHash)throw new Error('来源记录发生变化，回滚复制');
  const copyReports=db.prepare('SELECT data FROM reports WHERE course_id=?').all(newCourseId);
  for(const row of copyReports){const report=JSON.parse(row.data),session=JSON.parse(db.prepare('SELECT data FROM sessions WHERE id=?').get(report.teacherId).data);if(session.view.courseId!==newCourseId)throw new Error('报告来源未隔离');}
}).immediate();
console.log(JSON.stringify({created:true,courseId:newCourseId,title,backup,sourceUnchanged:true,independentPiFiles:files.length,emptySessions:emptySessions.size}));
db.close();
