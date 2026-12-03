import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { TeachingBackend } from '../../src/application/backend.ts';
import { configureNetwork } from '../../src/adapters/network.ts';

// Opt-in live check: reads the saved ModelScope key without printing it.
const sourceRoot=process.env.TEACHER_DATA_ROOT??join(process.cwd(),'.teacher-agent','learning');
let saved={};
try{saved=JSON.parse(await readFile(join(sourceRoot,'pi','auth.json'),'utf8'));}
catch(error){if(error.code!=='ENOENT')throw new Error('本地认证文件无法读取。');}
const apiKey=saved.modelscope?.key||process.env.MODELSCOPE_API_KEY;
if(!apiKey){console.error('未配置魔搭 Key：请在网页选择魔搭 ModelScope 并保存，或设置 MODELSCOPE_API_KEY。');process.exitCode=2;}
else{
  await configureNetwork();
  const root=await mkdtemp(join(tmpdir(),'teacher-ms-live-'));
  const app=new TeachingBackend(join(root,'data'));
  const model={provider:'modelscope',model:process.env.TEACHER_MODELSCOPE_MODEL_ID??'deepseek-ai/DeepSeek-V4.1-Flash-1017'};
  const safe=value=>JSON.stringify(value).replaceAll(apiKey,'[redacted]');
  const command=async input=>{const r=await app.execute(input);if(!r.ok)throw new Error(safe(r.error));return r.data;};
  let timer;
  try{
    const connected=await app.settings.test(model,apiKey);
    console.log(safe({step:'魔搭 DeepSeek 连接与流式文本',connected:connected.connected,model:connected.model,usage:connected.usage}));
    await command({type:'settings.update',expectedRevision:0,patch:{model},apiKey,apiKeyProvider:'modelscope'});
    const workspace=join(root,'materials');await mkdir(workspace);
    const {session}=await command({type:'teaching.create',title:'魔搭 DeepSeek 独立联调',workspace});
    const task=await command({type:'message.send',sessionId:session.id,text:'学习目标：学习 Python 循环。已有基础：会变量和加法。目标深度：能计算简单循环求和。请只调用 plan_learning 保存以上三项，调用后简短回复，不生成路线。'});
    await Promise.race([app.scheduler.idle(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('魔搭 DeepSeek 正式工具回合超过 120 秒，已停止本次独立测试。')),120000);})]);
    const final=app.scheduler.list().find(t=>t.id===task.id);
    const planning=app.store.planning(session.courseId)?.input;
    const passed=final?.status==='succeeded'&&Boolean(planning?.goal);
    console.log(safe({step:'主教学业务工具与回复',passed,status:final?.status,goalSaved:Boolean(planning?.goal)}));
    if(!passed)throw new Error('魔搭 DeepSeek 主教学工具回合未通过，不能只凭连接测试认定业务可用。');
  }catch(error){console.error(safe({passed:false,message:error.message}));process.exitCode=1;}
  finally{
    clearTimeout(timer);await app.dispose();
    const target=resolve(root);
    if(dirname(target)===resolve(tmpdir())&&basename(target).startsWith('teacher-ms-live-'))await rm(target,{recursive:true,force:true});
  }
}
