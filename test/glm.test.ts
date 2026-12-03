import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { TeachingBackend } from '../src/application/backend.ts';

const selection={provider:'glm',model:'glm-4.7-flash'};
const reply=(delta:object,reason='stop')=>new Response(`data: ${JSON.stringify({id:'glm-fixture',object:'chat.completion.chunk',created:0,model:selection.model,choices:[{index:0,delta,finish_reason:reason}]})}\n\ndata: [DONE]\n\n`,{headers:{'Content-Type':'text/event-stream'}});

describe('GLM mainland standard API',()=>{
  it('saves a separate key, completes a real SDK tool loop and restores configuration',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-glm-test-')),app=new TeachingBackend(root);
    let calls=0;
    const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
      const request=new Request(input,init),body=await request.json();
      expect(request.url).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions');
      expect(request.headers.get('authorization')).toBe('Bearer fake-glm-key');
      expect(body.model).toBe('glm-4.7-flash');
      expect(body.thinking).toEqual({type:'disabled'});
      expect(body.messages.some((m:{role:string})=>m.role==='developer')).toBe(false);
      expect(body.messages.some((m:{role:string})=>m.role==='system')).toBe(true);
      if(body.tools?.length){expect(body.tool_stream).toBe(true);expect(body.max_tokens).toBeGreaterThan(1024);}
      else expect(body.max_tokens).toBe(64);
      const index=calls++;
      if(index===1){
        expect(body.tools.some((t:{function:{name:string}})=>t.function.name==='plan_learning')).toBe(true);
        return reply({tool_calls:[{index:0,id:'glm-plan',type:'function',function:{name:'plan_learning',arguments:JSON.stringify({goal:'学习计算机组成'})}}]},'tool_calls');
      }
      if(index===2)expect(body.messages.some((m:{role:string})=>m.role==='tool'&&m)).toBe(true);
      return reply({content:'OK'});
    });
    const run=async(input:unknown)=>{const result:any=await app.execute(input);expect(result.ok,JSON.stringify(result.error)).toBe(true);return result.data;};
    try{
      expect(await app.settings.models('glm')).toEqual([{id:'glm-4.7-flash',name:'GLM-4.7-Flash'}]);
      await run({type:'settings.update',expectedRevision:0,patch:{model:{provider:'groq',model:'openai/gpt-oss-20b'}},apiKey:'fake-groq-key',apiKeyProvider:'groq'});
      await run({type:'settings.update',expectedRevision:1,patch:{model:selection},apiKey:'fake-glm-key',apiKeyProvider:'glm'});
      expect(await app.settings.test(selection)).toMatchObject({connected:true,model:selection});
      const {session}=await run({type:'teaching.create',title:'GLM SDK 回归',workspace:root});
      const task=await run({type:'message.send',sessionId:session.id,text:'学习计算机组成'});
      await app.scheduler.idle();
      expect(app.scheduler.list().find(t=>t.id===task.id)).toMatchObject({status:'succeeded'});
      expect(app.store.planning(session.courseId)?.input.goal).toBe('学习计算机组成');
      expect(calls).toBe(3);
      const view=await app.settings.view();
      expect(view).toMatchObject({model:selection,keyConfiguredByProvider:{glm:true,groq:true}});
      expect(JSON.stringify(view)).not.toContain('fake-glm-key');
      expect(JSON.stringify(app.store.objects('receipt'))).not.toContain('fake-glm-key');
      expect(JSON.parse(await readFile(join(root,'pi','auth.json'),'utf8'))).toMatchObject({glm:{key:'fake-glm-key'},groq:{key:'fake-groq-key'}});
      await app.dispose();
      const restored=new TeachingBackend(root);
      try{expect(await restored.settings.view()).toMatchObject({model:selection,keyConfiguredByProvider:{glm:true}});expect(await restored.settings.test(restored.settings.get().model)).toMatchObject({connected:true});}
      finally{await restored.dispose();}
    }finally{
      mock.mockRestore();await app.dispose();
      if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('teacher-glm-test-'))await rm(root,{recursive:true,force:true});
    }
  });

  it.each(['empty','truncated','unauthorized','overloaded'])('does not report %s responses as a successful connection',async(kind)=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-glm-test-')),app=new TeachingBackend(root);
    const mock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>['unauthorized','overloaded'].includes(kind)
      ?new Response(JSON.stringify({error:{code:kind==='overloaded'?'1305':'1000',message:kind==='overloaded'?'该模型当前访问量过大':'Invalid credentials'}}),{status:kind==='overloaded'?429:401,headers:{'Content-Type':'application/json'}})
      :reply({content:kind==='empty'?'':'O'},kind==='truncated'?'length':'stop'));
    try{
      await expect(app.settings.test(selection,'fake-glm-draft-key')).rejects.toThrow(kind==='unauthorized'?'智谱错误 1000':kind==='overloaded'?'智谱错误 1305':'未返回完整文本');
      expect(app.settings.get().model).toBeUndefined();
      expect(app.store.objects('receipt')).toHaveLength(0);
    }finally{
      mock.mockRestore();await app.dispose();
      if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('teacher-glm-test-'))await rm(root,{recursive:true,force:true});
    }
  });
});
