import { realpath, lstat, readFile, unlink } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import type { TeachingBackend } from './backend.ts';
import { ApplicationError } from './errors.ts';
import { inside } from '../adapters/local-files.ts';

export async function deleteHistory(backend:TeachingBackend,c:{type:'teaching.delete';courseId:string}|{type:'side.delete';sessionId:string}) {
  const {store,core,scheduler}=backend;
  const key=c.type==='teaching.delete'?c.courseId:c.sessionId;
  if(store.object('deleted',key))return {deleted:true};
  const records=store.sessions().filter(s=>c.type==='teaching.delete'?s.view.courseId===c.courseId:s.view.id===c.sessionId);
  if(c.type==='teaching.delete'&&!store.course(c.courseId))throw new ApplicationError('NOT_FOUND','教学不存在。');
  if(c.type==='side.delete'&&(!records.length||records[0].view.role!=='side'))throw new ApplicationError('FORBIDDEN','仅支持单独删除侧聊，正式会话关联策略未开放。');
  const courseId=c.type==='teaching.delete'?c.courseId:records[0].view.courseId;
  const canonicalRoot=await realpath(backend.dataRoot);
  const directory=await realpath(join(backend.dataRoot,'pi','sessions')).catch(e=>{if(e.code==='ENOENT')return resolve(join(backend.dataRoot,'pi','sessions'));throw e;});
  if(!inside(canonicalRoot,directory))throw new ApplicationError('FORBIDDEN','会话目录实际目标不在应用数据范围内。');
  const files:string[]=[];
  for(const r of records){if(!r.reference)continue;const p=resolve(r.reference.file);if(dirname(p)!==resolve(join(backend.dataRoot,'pi','sessions')))throw new ApplicationError('FORBIDDEN','拒绝清理应用目录外文件。');
    const meta=await lstat(p).catch(e=>{if(e.code==='ENOENT')return undefined;throw e;});if(!meta)continue;
    if(!meta.isFile()||meta.isSymbolicLink()||dirname(await realpath(p))!==directory)throw new ApplicationError('FORBIDDEN','拒绝清理链接或非应用文件。');
    const header=JSON.parse((await readFile(p,'utf8')).split('\n')[0]);if(header.id!==r.reference.sessionId)throw new ApplicationError('FORBIDDEN','会话文件身份不符。');
    if(store.sessions().some(s=>!records.some(r=>r.view.id===s.view.id)&&(s.reference?.sessionId===r.reference!.sessionId||s.reference?.file.toLowerCase()===p.toLowerCase())))throw new ApplicationError('FORBIDDEN','文件被其他会话关联。');files.push(p);
  }
  store.put('deleting',key,courseId,{courseId,sessionIds:records.map(r=>r.view.id),status:'deleting'});core.retire(records.map(r=>r.view.id));
  try{
    await scheduler.block(records.map(r=>r.view.id));await core.forget(records.map(r=>r.view.id));
    for(const p of files)await unlink(p);
    store.transaction(()=>{if(c.type==='teaching.delete')store.deleteCourse(courseId);else store.deleteSide(c.sessionId);store.remove('deleting',key);store.put('deleted',key,'',{deleted:true});for(const r of records)store.put('deleted',r.view.id,'',{deleted:true});});
    backend.purge(courseId,c.type==='side.delete'?c.sessionId:undefined);return {deleted:true};
  }catch{store.put('deleting',key,courseId,{courseId,sessionIds:records.map(r=>r.view.id),status:'failed'});throw new ApplicationError('RUNTIME_ERROR','删除未完成，目标保持禁止写入；可显式重试清理。');}
}
