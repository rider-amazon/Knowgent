import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';

const ids=['DeepSeek-V4.1-Flash-1017','DeepSeek-V4.1-Flash','DeepSeek-V4-Pro-0813','DeepSeek-V4-Pro','DeepSeek-V4-Flash-0731'].map(id=>`deepseek-ai/${id}`);
const selection={provider:'modelscope',model:ids[0]};
const reply=(delta:object,reason='stop')=>new Response(`data: ${JSON.stringify({id:'ms-fixture',object:'chat.completion.chunk',created:0,model:selection.model,choices:[{index:0,delta,finish_reason:reason}]})}\n\ndata: [DONE]\n\n`,{headers:{'Content-Type':'text/event-stream'}});
const cleanup=async(root:string)=>{if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('teacher-ms-test-'))await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});};

describe('魔搭 DeepSeek V4',()=>{
  it('shares one independent key across models, tests unsaved input and restores the SDK tool loop',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-ms-test-')),app=new TeachingBackend(root);
    let calls=0;
    const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
      const request=new Request(input,init),body=await request.json();
      expect(request.url).toBe('https://api-inference.modelscope.cn/v1/chat/completions');
      expect(request.headers.get('authorization')).toBe(`Bearer ${calls===0?'fake-ms-draft':'fake-ms-key'}`);
      expect(ids).toContain(body.model);expect(body.stream).toBe(true);
      expect(body.messages.some((m:{role:string})=>m.role==='developer')).toBe(false);
      expect(body.messages.some((m:{role:string})=>m.role==='system')).toBe(true);
      expect(body.thinking).toEqual({type:'disabled'});
      expect(body).not.toHaveProperty('reasoning_effort');expect(body).not.toHaveProperty('store');
      if(body.tools?.length){expect(body.max_tokens).toBeGreaterThan(1024);expect(body.tools.every((t:any)=>!t.function.strict)).toBe(true);}
      else expect(body.max_tokens).toBe(64);
      const index=calls++;
      if(index===6)return reply({reasoning_content:'Save the requested goal.',tool_calls:[{index:0,id:'ms-plan',type:'function',function:{name:'plan_learning',arguments:JSON.stringify({goal:'学习计算机组成'})}}]},'tool_calls');
      if(index===7){
        expect(body.messages.some((m:any)=>m.role==='tool'&&m.tool_call_id==='ms-plan')).toBe(true);
        expect(body.messages.find((m:any)=>m.role==='assistant'&&m.tool_calls?.length)?.reasoning_content).toBe('Save the requested goal.');
      }
      return reply({content:'OK'});
    });
    const run=async(input:unknown)=>{const r:any=await app.execute(input);expect(r.ok,JSON.stringify(r.error)).toBe(true);return r.data;};
    try{
      expect((await app.settings.models('modelscope')).map(m=>m.id)).toEqual([...ids,'Qwen/Qwen3.8-27B']);
      await run({type:'settings.update',expectedRevision:0,patch:{model:{provider:'deepseek',model:'deepseek-flash'}},apiKey:'fake-deepseek-key',apiKeyProvider:'deepseek'});
      const authPath=join(root,'pi','auth.json'),before=await readFile(authPath,'utf8');
      const draft=await run({type:'settings.test',confirm:true,draft:{selection,apiKey:'fake-ms-draft'}});
      await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===draft.id)?.status).toBe('succeeded');
      expect(await readFile(authPath,'utf8')).toBe(before);expect(app.settings.get().model?.provider).toBe('deepseek');
      for(const [index,model] of ids.entries()){
        await run({type:'settings.update',expectedRevision:index+1,patch:{model:{provider:'modelscope',model}},...(index===0?{apiKey:'fake-ms-key',apiKeyProvider:'modelscope'}:{})});
        expect(await app.settings.test({provider:'modelscope',model})).toMatchObject({connected:true});
      }
      const {session}=await run({type:'teaching.create',title:'魔搭 SDK 回归',workspace:root});
      const task=await run({type:'message.send',sessionId:session.id,text:'学习计算机组成'});
      await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===task.id)?.status).toBe('succeeded');
      expect(app.store.planning(session.courseId)?.input.goal).toBe('学习计算机组成');expect(calls).toBe(8);
      expect(JSON.parse(await readFile(authPath,'utf8'))).toMatchObject({deepseek:{key:'fake-deepseek-key'},modelscope:{key:'fake-ms-key'}});
      expect(await app.settings.view()).toMatchObject({keyConfiguredByProvider:{deepseek:true,modelscope:true}});
      expect(JSON.stringify(await app.settings.view())).not.toContain('fake-ms');
      expect(JSON.stringify(app.store.objects('receipt'))).not.toContain('fake-ms');
      await app.dispose();const restored=new TeachingBackend(root);
      try{expect(await restored.settings.view()).toMatchObject({model:{provider:'modelscope',model:ids.at(-1)},keyConfiguredByProvider:{modelscope:true}});expect(await restored.settings.test(restored.settings.get().model)).toMatchObject({connected:true});}
      finally{await restored.dispose();}
    }finally{mock.mockRestore();await app.dispose();await cleanup(root);}
  });

  it('runs Qwen tools with the saved ModelScope key and restores its selection',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-ms-test-')),app=new TeachingBackend(root);
    const model={provider:'modelscope',model:'Qwen/Qwen3.8-27B'};let calls=0;
    const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
      const request=new Request(input,init),body=await request.json();
      expect(request.url).toBe('https://api-inference.modelscope.cn/v1/chat/completions');
      expect(request.headers.get('authorization')).toBe('Bearer fake-ms-qwen');
      expect(body.model).toBe(model.model);expect(body.enable_thinking).toBe(false);
      expect(body).not.toHaveProperty('thinking');expect(body).not.toHaveProperty('reasoning_effort');
      expect(body.messages.some((m:any)=>m.role==='developer')).toBe(false);
      if(body.tools?.length)expect(body.max_tokens).toBe(16384);
      const index=calls++;
      if(index===1)return reply({tool_calls:[{index:0,id:'qwen-plan',type:'function',function:{name:'plan_learning',arguments:JSON.stringify({goal:'学习循环'})}}]},'tool_calls');
      if(index===2)expect(body.messages.some((m:any)=>m.role==='tool'&&m.tool_call_id==='qwen-plan')).toBe(true);
      return reply({content:'OK'});
    });
    try{
      const saved:any=await app.execute({type:'settings.update',expectedRevision:0,patch:{model},apiKey:'fake-ms-qwen',apiKeyProvider:'modelscope'});expect(saved.ok).toBe(true);
      expect(await app.settings.test(model)).toMatchObject({connected:true});
      const created:any=await app.execute({type:'teaching.create',title:'Qwen 回归',workspace:root});expect(created.ok).toBe(true);
      const task:any=await app.execute({type:'message.send',sessionId:created.data.session.id,text:'学习循环'});expect(task.ok).toBe(true);
      await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===task.data.id)?.status).toBe('succeeded');
      expect(app.store.planning(created.data.session.courseId)?.input.goal).toBe('学习循环');expect(calls).toBe(3);
      await app.dispose();const restored=new TeachingBackend(root);
      try{expect(await restored.settings.view()).toMatchObject({model,keyConfiguredByProvider:{modelscope:true}});expect(await restored.settings.test(model)).toMatchObject({connected:true});}
      finally{await restored.dispose();}
    }finally{mock.mockRestore();await app.dispose();await cleanup(root);}
  });

  it.each([400,401,402,403,404,429,500,503])('reports HTTP %s without exposing upstream credentials',async(status)=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-ms-test-')),app=new TeachingBackend(root);
    const mock=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({error:{message:'fake-ms-draft secret diagnostic'}}),{status,headers:{'Content-Type':'application/json'}}));
    try{
      let error='';try{await app.settings.test(selection,'fake-ms-draft');}catch(e){error=(e as Error).message;}
      expect(error).toContain(`HTTP ${status}`);expect(error).not.toContain('fake-ms-draft');expect(error).not.toContain('secret diagnostic');
      expect(app.settings.get().model).toBeUndefined();
    }finally{mock.mockRestore();await app.dispose();await cleanup(root);}
  });

  it.each(['empty','truncated','reasoning-only'])('rejects %s connections',async(kind)=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-ms-test-')),app=new TeachingBackend(root);
    const mock=vi.spyOn(globalThis,'fetch').mockResolvedValue(reply(kind==='reasoning-only'?{reasoning_content:'thinking'}:{content:kind==='empty'?'':'O'},kind==='truncated'?'length':'stop'));
    try{await expect(app.settings.test(selection,'fake-ms-key')).rejects.toThrow('未返回完整文本');}
    finally{mock.mockRestore();await app.dispose();await cleanup(root);}
  });
});
