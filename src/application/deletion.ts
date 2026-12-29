import { realpath, lstat, readFile, unlink } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { FINISH_PROMPT, reportEvidence } from '../domain/reports.ts';
import { matchesOriginalQuote } from './report-coordinator.ts';
import type { OriginalMessage } from './learning-ports.ts';
import type { TeachingBackend } from './backend.ts';
import { ApplicationError } from './errors.ts';
import {resolveSessionReference} from '../adapters/session-paths.ts';
import { inside } from '../adapters/local-files.ts';

export async function deleteHistory(backend:TeachingBackend,c:{type:'teaching.delete';courseId:string}|{type:'side.delete'|'session.delete';sessionId:string}) {
  const {store,core,scheduler}=backend;
  const key=c.type==='teaching.delete'?c.courseId:c.sessionId;
  if(store.object('deleted',key))return {deleted:true};
  const records=store.sessions().filter(s=>c.type==='teaching.delete'?s.view.courseId===c.courseId:s.view.id===c.sessionId);
  if(c.type==='teaching.delete'&&!store.course(c.courseId))throw new ApplicationError('NOT_FOUND','教学不存在。');
  if(c.type==='side.delete'&&(!records.length||records[0].view.role!=='side'))throw new ApplicationError('FORBIDDEN','仅支持单独删除侧聊，正式会话关联策略未开放。');
  if(c.type==='session.delete'&&!records.length)throw new ApplicationError('NOT_FOUND','会话不存在。');
  const courseId=c.type==='teaching.delete'?c.courseId:records[0].view.courseId;
  const reportPending=()=>store.reports(courseId).some(report=>report.status==='pending'&&(report.teacherId===key||records.some(r=>r.view.role==='main')));
  if(c.type==='session.delete'&&reportPending())throw new ApplicationError('CONFLICT','报告仍在审查中，请完成审查后再删除对话。');
  const originals=new Map<string, OriginalMessage & {entryId:string}>();
  if(c.type==='session.delete')for(const report of store.reports(courseId).filter(report=>report.teacherId===key)){
    for(const {path,ref} of reportEvidence(report.payload)){
      const saved=store.object<Array<OriginalMessage & {entryId:string}>>('report-evidence',key)?.find(e=>e.entryId===ref.entryId);
      const message=originals.get(ref.entryId)??saved??await backend.runtime.readOriginal(key,ref.entryId, true);
      if(!message||message.role!=='user'||message.text===FINISH_PROMPT||!matchesOriginalQuote(message.text,ref.quote))throw new ApplicationError('CONFLICT',`报告证据无法完整保留：${path} (entryId=${ref.entryId})，已取消删除。`);
      originals.set(ref.entryId,{...message,entryId:ref.entryId});
    }
  }
  const canonicalRoot=await realpath(backend.dataRoot);
  const directory=await realpath(join(backend.dataRoot,'pi','sessions')).catch(e=>{if(e.code==='ENOENT')return resolve(join(backend.dataRoot,'pi','sessions'));throw e;});
  if(!inside(canonicalRoot,directory))throw new ApplicationError('FORBIDDEN','会话目录实际目标不在应用数据范围内。');
  const files:string[]=[];
  for(const r of records){if(!r.reference)continue;const p=resolveSessionReference(backend.dataRoot,r.reference).path;if(dirname(p)!==resolve(join(backend.dataRoot,'pi','sessions')))throw new ApplicationError('FORBIDDEN','拒绝清理应用目录外文件。');
    const meta=await lstat(p).catch(e=>{if(e.code==='ENOENT')return undefined;throw e;});if(!meta)continue;
    if(!meta.isFile()||meta.isSymbolicLink()||dirname(await realpath(p))!==directory)throw new ApplicationError('FORBIDDEN','拒绝清理链接或非应用文件。');
    const header=JSON.parse((await readFile(p,'utf8')).split('\n')[0]);if(header.id!==r.reference.sessionId)throw new ApplicationError('FORBIDDEN','会话文件身份不符。');
    if(store.sessions().some(s=>!records.some(r=>r.view.id===s.view.id)&&(s.reference?.sessionId===r.reference!.sessionId||(s.reference&&resolveSessionReference(backend.dataRoot,s.reference).path.toLowerCase()===p.toLowerCase()))))throw new ApplicationError('FORBIDDEN','文件被其他会话关联。');files.push(p);
  }
  if(c.type==='session.delete'&&reportPending())throw new ApplicationError('CONFLICT','报告仍在审查中，请完成审查后再删除对话。');
  if(store.object('deleted',key))return {deleted:true};
  const inProgress=store.object<{status:string}>('deleting',key);if(inProgress&&inProgress.status!=='failed')throw new ApplicationError('BUSY','该对话正在删除。');
  if(c.type==='session.delete')store.put('report-evidence',key,courseId,[...originals.values()]);
  store.put('deleting',key,courseId,{courseId,sessionIds:records.map(r=>r.view.id),status:'deleting'});core.retire(records.map(r=>r.view.id));
  try{
    const sessionIds = records.map(record => record.view.id);
    await scheduler.block(c.type === 'teaching.delete' ? [...sessionIds, '$detour:' + courseId, '$observer:' + courseId] : sessionIds);
    await core.forget(sessionIds);
    for(const p of files)await unlink(p);
    store.transaction(()=>{if(c.type==='teaching.delete')store.deleteCourse(courseId);else if(c.type==='session.delete'&&records[0].view.role!=='side'){store.put('report-evidence',key,courseId,[...originals.values()]);store.deleteConversation(key);}else store.deleteSide(c.sessionId);store.remove('deleting',key);store.put('deleted',key,'',{deleted:true});for(const r of records)store.put('deleted',r.view.id,'',{deleted:true});});
    if(c.type==='session.delete'){const view=records[0].view;core.sourceRemoved(key,view.customName??`${view.displayName??view.nodeTitle??'会话'}${view.displayNumber?`(${view.displayNumber})`:''}`);}
    backend.purge(courseId,c.type!=='teaching.delete'?c.sessionId:undefined);return {deleted:true};
  }catch{store.put('deleting',key,courseId,{courseId,sessionIds:records.map(r=>r.view.id),status:'failed'});throw new ApplicationError('RUNTIME_ERROR','删除未完成，目标保持禁止写入；可显式重试清理。');}
}
