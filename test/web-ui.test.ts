import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';
import { startBackendServer } from '../src/web/server.ts';

describe('同源教学页面',()=>{
  it('只公开白名单静态资源，API 和本地目录选择仍需要同源认证',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-web-ui-test-'));
    const data=join(root,'app-data'),materials=join(root,'materials');
    await mkdir(materials);await mkdir(join(materials,'chapter'));await mkdir(join(materials,'.hidden'));await writeFile(join(materials,'notes.md'),'# 只读资料');
    const app=new TeachingBackend(data);
    const service=await startBackendServer(app,{token:'fixture-ui-test'});
    try{
      const index=await fetch(`${service.url}/`);expect(index.status).toBe(200);expect(await index.text()).toContain('教学工作台');
      expect(index.headers.get('content-security-policy')).toContain("connect-src 'self'");
      for(const path of ['/ui/app.js','/ui/style.css','/vendor/marked.js','/vendor/katex.js','/vendor/pdf.mjs','/vendor/pdf.worker.mjs']){
        const asset=await fetch(`${service.url}${path}`);expect(asset.status,path).toBe(200);await asset.arrayBuffer();
      }
      const request=(path:string,input:object,authorized=true,origin=service.url)=>fetch(`${service.url}${path}`,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...(authorized?{Authorization:'Bearer fixture-ui-test'}:{})},body:JSON.stringify(input)});
      expect((await request('/api/query',{type:'workspace.browse',path:materials},false)).status).toBe(403);
      expect((await request('/api/query',{type:'workspace.browse',path:materials},true,'http://other.invalid')).status).toBe(403);
      expect(await (await request('/api/query',{type:'workspace.browse',path:data})).json()).toMatchObject({ok:false});
      expect(await (await request('/api/query',{type:'workspace.browse',path:materials})).json()).toMatchObject({ok:true,data:{path:materials,directories:[{name:'chapter'}]}});
      expect((await fetch(`${service.url}/ui/nonpublic.ts`,{headers:{Authorization:'Bearer fixture-ui-test'}})).status).toBe(404);
      const created=await (await request('/api/command',{type:'teaching.create',title:'页面资料隔离',workspace:materials})).json();
      const sessionId=created.data.session.id,courseId=created.data.session.courseId;
      expect(await (await request('/api/query',{type:'file.preview',courseId,path:'notes.md'})).json()).toMatchObject({ok:true,data:{mime:'text/plain'}});
      expect(await (await request('/api/query',{type:'file.grants',sessionId})).json()).toMatchObject({ok:true,data:[]});
      expect(await (await request('/api/query',{type:'settings.models'})).json()).toMatchObject({ok:true,data:expect.arrayContaining([expect.objectContaining({id:expect.any(String)})])});
      expect(app.scheduler.list()).toHaveLength(0);
      for(let i=0;i<2;i++){
        const result=await (await request('/api/command',{type:'settings.test',confirm:true})).json();expect(result.ok).toBe(true);
        await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===result.data.id)?.status).toBe('failed'); // No configured model: never contacts a provider.
      }
    }finally{
      await service.close();
      const target=resolve(root);if(dirname(target)===resolve(tmpdir())&&basename(target).startsWith('teacher-web-ui-test-'))await rm(target,{recursive:true,force:true});
    }
  });
});
