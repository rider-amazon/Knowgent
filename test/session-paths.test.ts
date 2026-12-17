import {mkdtemp,mkdir,readFile,writeFile,rename,rm,symlink,readdir,access} from 'node:fs/promises';
import {join,resolve,dirname,basename,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import Database from 'better-sqlite3';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {TeachingBackend} from '../src/application/backend.ts';
import {resolveSessionReference,migrateSessionReferences} from '../src/adapters/session-paths.ts';
import {defaultDataRoot} from '../src/application/data-root.ts';
const roots:string[]=[],apps:TeachingBackend[]=[];
beforeEach(()=>vi.stubGlobal('fetch',()=>{throw new Error('Offline: no provider requests');}));
afterEach(async()=>{for(const app of apps.splice(0))await app.dispose();vi.unstubAllGlobals();for(const root of roots.splice(0)){if(dirname(resolve(root))!==resolve(tmpdir())||!basename(root).startsWith('knowgent-path-test-'))throw Error('Unsafe cleanup');await rm(root,{recursive:true,force:true});}});
async function temp(){const root=await mkdtemp(join(tmpdir(),'knowgent-path-test-'));roots.push(root);return root;}
async function command(app:TeachingBackend,input:unknown){const r:any=await app.execute(input);expect(r.ok,JSON.stringify(r)).toBe(true);return r.data;}
async function send(app:TeachingBackend,id:string,text:string){await command(app,{type:'message.send',sessionId:id,text});await app.scheduler.idle();}

describe('可移动的内部会话引用',()=>{
 it('旧绝对引用在目录搬迁后迁移、备份，恢复 main/teacher/侧聊、原文证据与待审报告；再次移动相对引用仍可用',async()=>{
  const root=await temp(),old=join(root,'before'),moved=join(root,'after');let app=new TeachingBackend(old);apps.push(app);
  const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
  const teacher=(await command(app,{type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
  await send(app,teacher.id,'开始');await send(app,teacher.id,'6');
  const side=(await command(app,{type:'session.open-side',sourceSessionId:teacher.id})).session;
  await app.scheduler.stop(main.id);await command(app,{type:'session.finish',sessionId:teacher.id});await app.scheduler.idle();
  const pending=app.store.reports('demo')[0];expect(pending.status).toBe('pending');
  const before=app.store.sessions();expect(before.every(s=>!s.reference||!isAbsolute(s.reference.file))).toBe(true);
  const originals=new Map<string,Buffer>();for(const s of before)if(s.reference){const content=await readFile(join(old,s.reference.file)).catch(e=>{if(e.code==='ENOENT')return null;throw e;});if(content)originals.set(s.view.id,content);}
  await app.dispose();
  const db=new Database(join(old,'teaching.sqlite'));for(const row of db.prepare('SELECT id,data FROM sessions').all() as Array<{id:string;data:string}>){const record=JSON.parse(row.data);if(record.reference){record.reference.file=join(old,record.reference.file);db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(record),row.id);}}db.close();
  expect(dirname(resolve(old))).toBe(resolve(root));expect(dirname(resolve(moved))).toBe(resolve(root));await rename(old,moved);
  app=new TeachingBackend(moved);apps.push(app);expect(app.store.sessionPathMigration.changed).toBe(before.length);expect(app.store.sessionPathMigration.backup).toBeTruthy();
  for(const record of app.store.sessions())if(record.reference){expect(record.reference.file).toMatch(/^pi\/sessions\/[^/]+\.jsonl$/);if(originals.has(record.view.id))expect(await readFile(join(moved,record.reference.file))).toEqual(originals.get(record.view.id));}
  const backup=new Database(app.store.sessionPathMigration.backup!,{readonly:true});expect(JSON.parse((backup.prepare('SELECT data FROM sessions WHERE id=?').get(main.id) as {data:string}).data).reference.file).toContain(old);backup.close();
  // A paused review is resumed only in this isolated offline fixture.
  await command(app,{type:'queue.resume',sessionId:main.id});await app.scheduler.idle();expect(app.store.reports('demo')[0].status).toBe('merged');
  const ref=pending.payload.criteria[0].evidence[0];expect(await app.runtime.readOriginal(teacher.id,ref.entryId)).toMatchObject({role:'user',text:'6'});
  await send(app,side.id,'独立侧聊继续');const clone=(await command(app,{type:'session.open-side',sourceSessionId:teacher.id})).session;
  await command(app,{type:'session.delete',sessionId:teacher.id,confirm:true});expect(app.store.reports('demo')[0].status).toBe('merged');
  const cloneRef=app.store.sessions().find(s=>s.view.id===clone.id)!.reference!;await access(join(moved,cloneRef.file));
  await app.dispose();const again=join(root,'again');await rename(moved,again);app=new TeachingBackend(again);apps.push(app);expect(app.store.sessionPathMigration.changed).toBe(0);
  await send(app,side.id,'再次移动后继续');expect(app.scheduler.list().at(-1)?.status).toBe('succeeded');
  const sideRef=app.store.sessions().find(s=>s.view.id===side.id)!.reference!;await command(app,{type:'side.delete',sessionId:side.id,confirm:true});await expect(access(join(again,sideRef.file))).rejects.toThrow();
  expect(app.store.course('demo')).toBeDefined();
 });
 it('拒绝越界、身份不符、文件链接和目录链接，且不修改目标',async()=>{
  const root=await temp(),data=join(root,'data'),directory=join(data,'pi','sessions');await mkdir(directory,{recursive:true});
  const content=JSON.stringify({type:'session',id:'right'})+'\n';await writeFile(join(directory,'right.jsonl'),content);
  expect(()=>resolveSessionReference(data,{sessionId:'wrong',file:'pi/sessions/right.jsonl'})).toThrow('身份');
  for(const file of ['../outside.jsonl','pi/sessions/../outside.jsonl','pi/sessions/nested/file.jsonl','pi/sessions/file.jsonl:stream'])expect(()=>resolveSessionReference(data,{sessionId:'right',file})).toThrow();
  const outside=join(root,'outside');await mkdir(outside);await writeFile(join(outside,'outside.jsonl'),content);
  await symlink(outside,join(directory,'link.jsonl'),'junction');expect(()=>resolveSessionReference(data,{sessionId:'right',file:'pi/sessions/link.jsonl'})).toThrow();
  const otherData=join(root,'linked-data');await mkdir(join(otherData,'pi'),{recursive:true});await symlink(outside,join(otherData,'pi','sessions'),'junction');expect(()=>resolveSessionReference(otherData,{sessionId:'right',file:'pi/sessions/outside.jsonl'})).toThrow();expect(await readFile(join(outside,'outside.jsonl'),'utf8')).toBe(content);
 });
 it('迁移失败不部分改写；仅无消息的未落盘会话可规范化缺失引用',async()=>{
  const root=await temp();const app=new TeachingBackend(root);apps.push(app);const main=(await command(app,{type:'session.open-main',courseId:'demo'})).session;
  await app.dispose();const db=new Database(join(root,'teaching.sqlite'));
  try{const row=db.prepare('SELECT data FROM sessions WHERE id=?').get(main.id) as {data:string};const record=JSON.parse(row.data);record.reference={sessionId:'empty-id',file:join(root,'old','pi','sessions','empty.jsonl')};db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(record),main.id);
   expect(migrateSessionReferences(db,root).changed).toBe(1);expect(migrateSessionReferences(db,root).changed).toBe(0);
   db.prepare('INSERT INTO messages VALUES (?,?,?)').run('m',main.id,JSON.stringify({id:'m',role:'user',text:'历史',runId:'r'}));const saved=(db.prepare('SELECT data FROM sessions WHERE id=?').get(main.id) as {data:string}).data;
   expect(()=>migrateSessionReferences(db,root)).toThrow('缺失');expect((db.prepare('SELECT data FROM sessions WHERE id=?').get(main.id) as {data:string}).data).toBe(saved);
  }finally{db.close();}
 });
 it('默认数据目录不随进程工作目录改变',async()=>{const before=defaultDataRoot();expect(before).toMatch(/\.teacher-agent/);expect(isAbsolute(before)).toBe(true);expect(defaultDataRoot('demo')).not.toBe(before);const result=await promisify(execFile)(process.execPath,['--input-type=module','-e',`import {defaultDataRoot} from ${JSON.stringify(new URL('../src/application/data-root.ts',import.meta.url).href)};console.log(defaultDataRoot());`],{cwd:await temp()});expect(result.stdout.trim()).toBe(before);});
});
