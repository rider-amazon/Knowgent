import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';
import { startBackendServer } from '../src/web/server.ts';
import { configuredModel } from '../src/adapters/pi-model.ts';

describe('同源教学页面',()=>{
  it('只公开白名单静态资源，API 和本地目录选择仍需要同源认证',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-web-ui-test-'));
    const data=join(root,'app-data'),materials=join(root,'materials');
    await mkdir(materials);await mkdir(join(materials,'chapter'));await mkdir(join(materials,'.hidden'));await writeFile(join(materials,'notes.md'),'# 只读资料');
    const app=new TeachingBackend(data);
    const selectFolder=vi.fn<(initialPath:string)=>Promise<string|null>>().mockResolvedValue(materials);
    const service=await startBackendServer(app,{token:'fixture-ui-test',selectFolder});
    try{
      const index=await fetch(`${service.url}/`);expect(index.status).toBe(200);expect(await index.text()).toContain('教学工作台');
      for(const variant of ['light','dark'])for(const [name,size] of [['favicon-16',16],['favicon-32',32],['icon-64',64],['knowgent-icon',128],['icon-256',256],['knowgent-logo',512]] as const){
        const asset=await fetch(`${service.url}/assets/brand/${variant}/${name}.png`);
        expect(asset.status).toBe(200);expect(asset.headers.get('content-type')).toBe('image/png');
        const bytes=Buffer.from(await asset.arrayBuffer());expect(bytes.readUInt32BE(16)).toBe(size);expect(bytes.readUInt32BE(20)).toBe(size);
      }
      expect((await fetch(`${service.url}/favicon.ico`)).status).toBe(200);
      expect((await fetch(`${service.url}/ui/brand.js`)).status).toBe(200);
      expect((await fetch(`${service.url}/assets/brand/light/../private.png`)).status).toBe(403);
      expect(index.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect(index.headers.get('content-security-policy')).toContain("font-src 'self'");
      expect(index.headers.get('cache-control')).toBe('no-store');
      for(const path of ['/ui/app.js','/ui/style.css','/ui/theme.css','/ui/fonts.css','/vendor/marked.js','/vendor/katex.js','/vendor/pdf.mjs','/vendor/pdf.worker.mjs']){
        const asset=await fetch(`${service.url}${path}`);expect(asset.status,path).toBe(200);await asset.arrayBuffer();
      }
      for(const file of ['geist-71dab8bedba3','geist-mono-0e746fc18223','source-han-sans-cn-f87772cec174']){
        const font=await fetch(`${service.url}/fonts/${file}.woff2`);
        expect(font.status).toBe(200);expect(font.headers.get('content-type')).toBe('font/woff2');
        expect(font.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
        expect(Buffer.from(await font.arrayBuffer()).subarray(0,4).toString()).toBe('wOF2');
      }
      expect((await fetch(`${service.url}/fonts/manifest.json`,{headers:{Authorization:'Bearer fixture-ui-test'}})).status).toBe(404);
      const request=(path:string,input:object,authorized=true,origin=service.url)=>fetch(`${service.url}${path}`,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...(authorized?{Authorization:'Bearer fixture-ui-test'}:{})},body:JSON.stringify(input)});
      const picker='/api/workspace/select-folder';
      expect((await request(picker,{},false)).status).toBe(403);
      expect((await request(picker,{},true,'http://other.invalid')).status).toBe(403);
      expect(selectFolder).not.toHaveBeenCalled();
      expect(await (await request(picker,{initialPath:17})).json()).toMatchObject({ok:false,error:{code:'INVALID_INPUT'}});
      expect(selectFolder).not.toHaveBeenCalled();
      expect(await (await request(picker,{initialPath:materials})).json()).toMatchObject({ok:true,data:{path:materials}});
      expect(selectFolder).toHaveBeenLastCalledWith(materials);
      selectFolder.mockResolvedValueOnce(null);
      expect(await (await request(picker,{})).json()).toMatchObject({ok:true,data:{path:null}});
      selectFolder.mockResolvedValueOnce(data);
      expect(await (await request(picker,{})).json()).toMatchObject({ok:false}); // Private application data stays inaccessible.
      selectFolder.mockRejectedValueOnce(new Error('fixture dialog failure'));
      expect(await (await request(picker,{})).json()).toMatchObject({ok:false,error:{code:'RUNTIME_ERROR'}});
      let complete!:(path:null)=>void;
      selectFolder.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
      const waiting=request(picker,{});
      await vi.waitFor(()=>expect(complete).toBeTypeOf('function'));
      expect(await (await request(picker,{})).json()).toMatchObject({ok:false,error:{code:'CONFLICT'}});
      complete(null);expect(await (await waiting).json()).toMatchObject({ok:true,data:{path:null}});
      expect(await (await request(picker,{})).json()).toMatchObject({ok:true,data:{path:materials}});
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
        await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===result.data.id)).toMatchObject({status:'failed',result:{ok:false,error:{message:'请先选择模型并保存设置。'}}}); // No configured model: never contacts a provider.
      }
      const groqModels=await (await request('/api/query',{type:'settings.models',provider:'groq'})).json();
      expect(groqModels).toMatchObject({ok:true,data:expect.arrayContaining([expect.objectContaining({id:'openai/gpt-oss-20b'})])});
      expect(groqModels.data.some((model:{id:string})=>model.id.startsWith('deepseek'))).toBe(false);
      const save=(expectedRevision:number,provider:string,model:string,apiKey?:string,apiKeyProvider=provider)=>request('/api/command',{type:'settings.update',expectedRevision,patch:{model:{provider,model}},...(apiKey?{apiKey,apiKeyProvider}:{})});
      const deepseekKey='fixture-deepseek-not-real',groqKey='fixture-groq-not-real';
      expect(await (await save(0,'deepseek','deepseek-flash',deepseekKey)).json()).toMatchObject({ok:true,data:{keyConfiguredByProvider:{deepseek:true,groq:false}}});
      const authPath=join(data,'pi','auth.json');
      const authBefore=await readFile(authPath,'utf8'),draftKey='fixture-groq-draft-not-real';
      const selection={provider:'groq',model:'openai/gpt-oss-20b'};
      const providerCalls:{url:string;authorization:string|null;model:string}[]=[];
      const localFetch=globalThis.fetch;
      const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
        const outgoing=new Request(input,init);
        if(new URL(outgoing.url).origin===service.url)return localFetch(outgoing);
        if(outgoing.url!=='https://api.groq.com/openai/v1/chat/completions')throw new Error('Unexpected external request');
        const body=await outgoing.json();
        providerCalls.push({url:outgoing.url,authorization:outgoing.headers.get('authorization'),model:body.model});
        const chunk={id:'fixture',object:'chat.completion.chunk',created:0,model:body.model,choices:[{index:0,delta:{content:'OK'},finish_reason:'stop'}]};
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,{headers:{'Content-Type':'text/event-stream'}});
      });
      try{
        const draftTest=await (await request('/api/command',{type:'settings.test',confirm:true,draft:{selection,apiKey:draftKey}})).text();
        expect(JSON.parse(draftTest)).toMatchObject({ok:true,data:{model:selection}});
        expect(draftTest).not.toContain(draftKey);
        await app.scheduler.idle();
        expect(app.scheduler.list().find(t=>t.id===JSON.parse(draftTest).data.id)).toMatchObject({status:'succeeded',result:{data:{connected:true,model:selection}}});
        expect(providerCalls).toEqual([{url:'https://api.groq.com/openai/v1/chat/completions',authorization:`Bearer ${draftKey}`,model:selection.model}]);
      }finally{fetchMock.mockRestore();}
      expect(await readFile(authPath,'utf8')).toBe(authBefore);
      expect(app.settings.get()).toMatchObject({revision:1,model:{provider:'deepseek',model:'deepseek-flash'}});
      expect(await (await save(1,'groq','openai/gpt-oss-20b',groqKey,'deepseek')).json()).toMatchObject({ok:false,error:{code:'INVALID_INPUT'}});
      expect(await (await save(1,'groq','deepseek-flash',groqKey)).json()).toMatchObject({ok:false,error:{code:'MODEL_NOT_CONFIGURED'}});
      const saved=await (await save(1,'groq','openai/gpt-oss-20b',groqKey)).text();
      expect(JSON.parse(saved)).toMatchObject({ok:true,data:{model:{provider:'groq',model:'openai/gpt-oss-20b'},keyConfiguredByProvider:{deepseek:true,groq:true}}});
      expect(JSON.parse(await readFile(authPath,'utf8'))).toMatchObject({deepseek:{key:deepseekKey},groq:{key:groqKey}});
      const {model}=await configuredModel(join(data,'pi'),{provider:'groq',model:'openai/gpt-oss-20b'});
      expect(model).toMatchObject({provider:'groq',baseUrl:'https://api.groq.com/openai/v1'});
      expect(await (await save(2,'deepseek','deepseek-flash')).json()).toMatchObject({ok:true});
      expect(JSON.parse(await readFile(authPath,'utf8'))).toMatchObject({deepseek:{key:deepseekKey},groq:{key:groqKey}});
      for(const response of [saved,await (await request('/api/query',{type:'settings.get'})).text(),await (await request('/api/query',{type:'backend.state'})).text(),JSON.stringify(app.store.objects('receipt'))]){
        expect(response).not.toContain(deepseekKey);expect(response).not.toContain(groqKey);expect(response).not.toContain(draftKey);
      }
    }finally{
      await service.close();
      const target=resolve(root);if(dirname(target)===resolve(tmpdir())&&basename(target).startsWith('teacher-web-ui-test-'))await rm(target,{recursive:true,force:true});
    }
  });
});
