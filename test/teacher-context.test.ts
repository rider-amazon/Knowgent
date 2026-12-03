import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename,resolve} from 'node:path';
import {describe,it,expect,vi} from 'vitest';
import {TeachingBackend} from '../src/application/backend.ts';
import {prepareTeacher,selectTeacherContext} from '../src/application/teacher-context.ts';
import {submittedReport,auditDecision} from '../src/domain/assessment.ts';
import {ReportCoordinator} from '../src/application/report-coordinator.ts';

describe('teacher 学习交接',()=>{
  it('freezes selected reports, hides process from prompts, denies other reports and survives restart',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-context-'));let app=new TeachingBackend(root);
    const run=async(c:unknown)=>{const r:any=await app.execute(c);expect(r.ok,JSON.stringify(r.error)).toBe(true);return r.data;};
    const query=async(c:unknown)=>{const r:any=await app.query(c);expect(r.ok,JSON.stringify(r.error)).toBe(true);return r.data;};
    let calls=0;
    const fetch=vi.spyOn(globalThis,'fetch').mockImplementation(async(input,init)=>{
      const body=await new Request(input,init).json();
      if(calls===0){const system=JSON.stringify(body.messages.filter((m:any)=>['system','developer'].includes(m.role)));expect(system).toContain('会加法');expect(system).toContain('只含完成情况');expect(system).not.toContain('旧错误秘密');expect(system).not.toContain('未选报告秘密');expect(system).not.toContain('更新后秘密');}
      if(calls===1){const text=JSON.stringify(body.messages.filter((m:any)=>m.role==='tool'));expect(text).toContain('旧错误秘密');expect(text).not.toContain('更新后秘密');}
      const delta=calls++===0?{tool_calls:[{index:0,id:'history-read',type:'function',function:{name:'read_learning_process',arguments:'{"nodeId":"A"}'}}]}:{content:'根据历史纠正本次理解。'};
      return new Response(`data: ${JSON.stringify({id:'context-test',object:'chat.completion.chunk',created:0,model:'openai/gpt-oss-20b',choices:[{index:0,delta,finish_reason:calls===1?'tool_calls':'stop'}]})}\n\ndata: [DONE]\n\n`,{headers:{'Content-Type':'text/event-stream'}});
    });
    try{
      app.store.saveCourse({id:'context',title:'交接测试',goal:'总目标',depth:'基础',fixture:false});
      app.store.savePlanning({courseId:'context',revision:1,status:'frozen',input:{goal:'总目标',basis:'会加法',depth:'基础'},questions:[]});
      app.store.saveRoute({courseId:'context',version:1,status:'frozen',nodes:['A','B','C'].map((id,i)=>({id,title:id,goal:id+'目标',criteria:['标准'],dependencies:i?[['A','B'][i-1]]:[]}))});
      for(const id of ['A','B','C'])app.store.setState('context',{nodeId:id,progress:'用户跳过',mastery:'未知',revision:0,advanced:true});
      await run({type:'settings.update',expectedRevision:0,patch:{model:{provider:'groq',model:'openai/gpt-oss-20b'}},apiKey:'fake-context-key',apiKeyProvider:'groq'});
      const source=(await run({type:'session.open-teacher',courseId:'context',nodeId:'A'})).session;
      const report:any={id:'selected',courseId:'context',nodeId:'A',teacherId:source.id,routeVersion:1,stateRevision:0,status:'merged',createdAt:'2026-01-01',payload:{activityCompleted:true,completionSummary:'只含完成情况',criteria:[{index:0,outcome:'met',reason:'判断理由',evidence:[]}],learningProcess:[{topic:'地址分配',observation:'旧错误秘密',evidence:[]}]}};
      app.store.saveReport(report);
      const source2=(await run({type:'session.open-teacher',courseId:'context',nodeId:'A'})).session;
      app.store.saveReport({...report,id:'not-selected',teacherId:source2.id,payload:{...report.payload,learningProcess:[{topic:'其他',observation:'未选报告秘密',evidence:[]}]}});
      const p=await query({type:'teacher.prepare',courseId:'context',nodeId:'B'});
      expect((await app.execute({type:'session.open-teacher',courseId:'context',nodeId:'B'})) as any).toMatchObject({ok:false});
      expect((await app.execute({type:'session.open-teacher',courseId:'context',nodeId:'B',selection:{fingerprint:p.fingerprint,reports:{A:'foreign'}}})) as any).toMatchObject({ok:false});
      app.store.setState('context',{nodeId:'A',progress:'已完成',mastery:'已验证',revision:2,advanced:true});
      expect((await app.execute({type:'session.open-teacher',courseId:'context',nodeId:'B',selection:{fingerprint:p.fingerprint,reports:{A:'selected'}}})) as any).toMatchObject({ok:false,error:{code:'CONFLICT'}});
      const fresh=await query({type:'teacher.prepare',courseId:'context',nodeId:'B'});
      const teacher=(await run({type:'session.open-teacher',courseId:'context',nodeId:'B',selection:{fingerprint:fresh.fingerprint,reports:{A:'selected'}}})).session;
      expect(app.store.states('context').find(s=>s.nodeId==='A')?.revision).toBe(2);
      app.store.saveReport({...report,payload:{...report.payload,learningProcess:[{topic:'改动',observation:'更新后秘密',evidence:[]}]}});
      await app.dispose();app=new TeachingBackend(root);
      const record=app.store.sessions().find(s=>s.view.id===teacher.id)!;
      expect(record.learningHistory?.[0].report.payload.learningProcess?.[0].observation).toBe('旧错误秘密');
      expect(JSON.stringify(record.spec)).not.toContain('旧错误秘密');
      const bindings=(app.core as any).runtimeOptions(teacher.id).bindings;
      expect(()=>bindings.readLearningProcess('C')).toThrow('没有本次选定');
      const task=await run({type:'message.send',sessionId:teacher.id,text:'我又混淆了地址分配'});await app.scheduler.idle();expect(app.scheduler.list().find(t=>t.id===task.id)?.status).toBe('succeeded');expect(calls).toBe(2);
      const c=await query({type:'teacher.prepare',courseId:'context',nodeId:'C'});expect(c.predecessors.map((n:any)=>n.node.id)).toEqual(['A','B']);
      expect((await app.execute({type:'session.open-teacher',courseId:'context',nodeId:'C',selection:{fingerprint:c.fingerprint,reports:{A:'selected'}}})) as any).toMatchObject({ok:false});
      const before=app.store.sessions().length,originalOpen=app.runtime.open.bind(app.runtime);
      const opening=vi.spyOn(app.runtime,'open').mockImplementation(async(...args)=>{const ref=await originalOpen(...args);const state=app.store.states('context').find(s=>s.nodeId==='A')!;app.store.setState('context',{...state,revision:state.revision+1});return ref;});
      try{expect((await app.execute({type:'session.open-teacher',courseId:'context',nodeId:'C',selection:{fingerprint:c.fingerprint,reports:{A:'selected',B:null}}})) as any).toMatchObject({ok:false,error:{code:'CONFLICT'}});expect(app.store.sessions()).toHaveLength(before);}
      finally{opening.mockRestore();}
    }finally{fetch.mockRestore();await app.dispose();if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('teacher-context-'))await rm(root,{recursive:true,force:true,maxRetries:3});}
  });

  it('validates process evidence before accepting the two-part report',async()=>{
    const root=await mkdtemp(join(tmpdir(),'teacher-context-')),app=new TeachingBackend(root);
    try{
      const created:any=await app.execute({type:'session.open-teacher',courseId:'demo',nodeId:'loop'});expect(created.ok).toBe(true);
      const coordinator=new ReportCoordinator(app.store,async(_id,entryId)=>entryId==='student'?{role:'user',text:'我把终点也加进去了'}:undefined);
      const payload={activityCompleted:true,completionSummary:'完成练习，仍有错误',criteria:[{index:0,outcome:'not_met',reason:'终点错误',evidence:[{entryId:'student',quote:'我把终点也加进去了'}]}],learningProcess:[{topic:'range 边界',observation:'学生把终点计入',evidence:[{entryId:'student',quote:'伪造的话'}]}]};
      await expect(coordinator.bindings(created.data.session.id).submitReport(payload)).rejects.toThrow('Invalid evidence');
      expect(app.store.reports('demo')).toHaveLength(0);
      payload.learningProcess[0].evidence[0].quote='我把终点也加进去了';
      expect(await coordinator.bindings(created.data.session.id).submitReport(payload)).toMatchObject({payload:{completionSummary:payload.completionSummary,learningProcess:payload.learningProcess},status:'pending'});
    }finally{await app.dispose();if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('teacher-context-'))await rm(root,{recursive:true,force:true,maxRetries:3});}
  });

  it('keeps legacy reports factual, excludes rejected reports, and requires process fidelity in review',()=>{
    const course={id:'c',title:'c',goal:'g',depth:'d',fixture:true};
    const route:any={courseId:'c',version:1,status:'frozen',nodes:[{id:'A',title:'A',goal:'g',criteria:['k']},{id:'B',title:'B',goal:'g',criteria:['k']}]};
    const report:any={id:'r',nodeId:'A',courseId:'c',routeVersion:1,status:'merged',payload:{activityCompleted:true,criteria:[{index:0,outcome:'met',reason:'不要默认注入过程',evidence:[]}]}};
    const p=prepareTeacher(course,route,[{nodeId:'A',revision:1,mastery:'已验证',progress:'已完成'}],[report,{...report,id:'reject',status:'rejected'}],'B');
    expect(p.predecessors[0].reports).toHaveLength(1);
    const context=selectTeacherContext(p,{fingerprint:p.fingerprint,reports:{A:'r'}});
    expect(JSON.stringify(context.previousLearning)).not.toContain('不要默认注入过程');expect(context.previousLearning[0].completion?.summary).toBeNull();
    const payload=submittedReport({activityCompleted:true,completionSummary:'完成',learningProcess:[{topic:'k',observation:'提示后纠正',evidence:[]}],criteria:[{index:0,assessment:'student_answer_meets_standard',reason:'理由',evidence:[]}]});
    const audit={criteria:[{index:0,assessment:'student_answer_meets_standard',reason:'核对'}],reason:'核对'};
    expect(auditDecision(payload,1,audit)).toBe('reject');expect(auditDecision(payload,1,{...audit,processFaithful:true})).toBe('approve');
  });
});
