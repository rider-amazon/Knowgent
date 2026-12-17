import {basename,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {closeSync,existsSync,lstatSync,mkdirSync,openSync,readSync,realpathSync} from 'node:fs';
import type Database from 'better-sqlite3';
import type {RuntimeReference,StoredSession} from '../application/learning-ports.ts';
import {ApplicationError} from '../application/errors.ts';

const deny=(message:string):never=>{throw new ApplicationError('FORBIDDEN',message);};
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function inside(root:string,path:string){const rel=relative(root,path);return rel===''||(!rel.startsWith('..')&&!isAbsolute(rel));}
export function resolveSessionReference(dataRoot:string,ref:RuntimeReference,allowMissing=true,piRoot=join(resolve(dataRoot),'pi')){
  const root=resolve(dataRoot),directory=join(resolve(piRoot),'sessions');let name:string;
  if(isAbsolute(ref.file)){
    const path=resolve(ref.file);name=basename(path);
    // Legacy relocations only map a Pi sessions filename into the CURRENT data root.
    if(!same(dirname(path),directory)&&!(same(basename(dirname(path)),'sessions')&&same(basename(dirname(dirname(path))),'pi')))deny('会话引用不在 Pi 会话目录中。');
  }else{
    const parts=ref.file.replaceAll('\\','/').split('/');
    if(parts.length!==3||parts[0]!=='pi'||parts[1]!=='sessions')deny('内部会话引用必须相对数据目录，且仅指向 pi/sessions。');
    name=parts[2];
  }
  if(!name||name==='.'||name==='..'||/[\\/:\0]/.test(name)||!name.endsWith('.jsonl'))deny('会话文件名无效。');
  const path=join(directory,name),file=`pi/sessions/${name}`;
  if(existsSync(directory)&&!inside(realpathSync(root),realpathSync(directory)))deny('会话目录实际目标位于应用数据目录外。');
  const meta=(()=>{try{return lstatSync(path);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}})();
  if(meta){
    if(!meta.isFile()||meta.isSymbolicLink()||!same(dirname(realpathSync(path)),realpathSync(directory)))deny('拒绝会话链接或非应用文件。');
    const fd=openSync(path,'r');let header:{type?:string;id?:string};
    try{const buffer=Buffer.alloc(65536);const count=readSync(fd,buffer,0,buffer.length,0);const line=buffer.subarray(0,count).toString('utf8').split('\n')[0];header=JSON.parse(line);}catch{throw new ApplicationError('INVALID_INPUT','无法读取会话文件身份。');}finally{closeSync(fd);}
    if(header.type!=='session'||header.id!==ref.sessionId)deny('会话文件身份不符，拒绝自动迁移或读取。');
  }else if(!allowMissing)throw new ApplicationError('NOT_FOUND','原始会话文件缺失；已保留记录，不能以空会话替代。');
  return {path,reference:{sessionId:ref.sessionId,file},exists:!!meta};
}

// Run before loading sessions. Plan all updates first and back up before any write.
export function migrateSessionReferences(db:Database.Database,dataRoot:string){
  const changes:Array<{id:string;before:string;after:string}>=[];
  for(const row of db.prepare('SELECT id,data FROM sessions').all() as Array<{id:string;data:string}>){
    const record=JSON.parse(row.data) as StoredSession;if(!record.reference)continue;
    if(db.prepare("SELECT 1 FROM backend_objects WHERE kind IN ('deleted','deleting') AND id IN (?,?) LIMIT 1").get(row.id,record.view.courseId))continue;
    const hasMessages=!!db.prepare('SELECT 1 FROM messages WHERE session_id=? LIMIT 1').get(row.id);
    const next=resolveSessionReference(dataRoot,record.reference,!hasMessages).reference;
    if(next.file!==record.reference.file){record.reference=next;changes.push({id:row.id,before:row.data,after:JSON.stringify(record)});}
  }
  if(!changes.length)return {changed:0,backup:null};
  const directory=join(resolve(dataRoot),'backups');mkdirSync(directory,{recursive:true});
  const backup=join(directory,`before-relative-sessions-${Date.now()}.sqlite`);db.prepare('VACUUM INTO ?').run(backup);
  db.transaction(()=>{for(const row of changes){const result=db.prepare('UPDATE sessions SET data=? WHERE id=? AND data=?').run(row.after,row.id,row.before);if(result.changes!==1)throw new ApplicationError('CONFLICT','会话记录在迁移期间发生变化，已回滚。');}}).immediate();
  return {changed:changes.length,backup};
}
