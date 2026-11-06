import { realpath, stat } from 'node:fs/promises';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import { inside, resolvedFile, extract } from '../adapters/local-files.ts';
import { ApplicationError } from './errors.ts';
interface Grant {sessionId:string;courseId:string;path:string}
export class FileAccess {
  private readonly store:SqliteLearningStore;
  private readonly protectedRoot?:string;
  constructor(store:SqliteLearningStore,protectedRoot?:string){this.store=store;this.protectedRoot=protectedRoot;}
  async assertPublic(path:string):Promise<void>{if(this.protectedRoot&&inside(await realpath(this.protectedRoot),await realpath(path)))throw new ApplicationError('FORBIDDEN','应用内部数据和认证文件不作为教学资料开放。');}
  private scope(id:string){const s=this.store.sessions().find(s=>s.view.id===id);const c=s&&this.store.course(s.view.courseId);if(!s||!c?.workspace||this.store.object('deleting',id)||this.store.object('deleting',c.id))throw new ApplicationError('NOT_FOUND','目标会话无可用工作区。');return {s,c};}
  async authorize(id:string,path:string,confirmExternal:boolean):Promise<Grant>{
    const {s,c}=this.scope(id), root=await realpath(c.workspace!), actual=await resolvedFile(path,root);
    await this.assertPublic(actual);
    if(!inside(root,actual)&&!confirmExternal)throw new ApplicationError('FORBIDDEN',`需要用户逐文件确认：${actual}；会话：${id}`);
    if(!(await stat(actual)).isFile())throw new ApplicationError('INVALID_INPUT','只能授权具体文件。');
    this.scope(id);
    const grant={sessionId:id,courseId:s.view.courseId,path:actual};this.store.put('grant',`${id}:${actual.toLowerCase()}`,c.id,grant);return grant;
  }
  grants(id:string){this.scope(id);return this.store.objects<Grant>('grant').filter(g=>g.sessionId===id);}
  revoke(id:string,path:string):void{this.scope(id);for(const g of this.grants(id))if(g.path===path)this.store.remove('grant',`${id}:${g.path.toLowerCase()}`);}
  async read(id:string,path:string):Promise<{path:string;text:string}>{
    const {c}=this.scope(id),actual=await resolvedFile(path,c.workspace!);
    await this.assertPublic(actual);
    const grant=this.store.object<Grant>('grant',`${id}:${actual.toLowerCase()}`);
    if(!grant||grant.path!==actual)throw new ApplicationError('FORBIDDEN','此会话没有该文件的读取授权。');
    // Resolve again before opening: a moved junction must not inherit the old grant.
    if(await realpath(grant.path)!==actual)throw new ApplicationError('FORBIDDEN','文件目标已变化。');
    return extract(actual);
  }
}
