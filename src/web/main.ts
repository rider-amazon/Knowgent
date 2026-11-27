import { join } from 'node:path';
import { TeachingBackend } from '../application/backend.ts';
import { startBackendServer } from './server.ts';
import { configureNetwork } from '../adapters/network.ts';

await configureNetwork();

const provider=process.env.TEACHER_MODEL_PROVIDER,model=process.env.TEACHER_MODEL_ID;
if(Boolean(provider)!==Boolean(model))throw new Error('provider和model必须同时设置。');
const backend=new TeachingBackend(process.env.TEACHER_DATA_ROOT??join(process.cwd(),'.teacher-agent','learning'),{model:provider&&model?{provider,model}:undefined});
const server=await startBackendServer(backend,{port:Number(process.env.TEACHER_PORT??4317)});
console.log(`本地教学工作台：${server.url}/\n在页面连接框输入本进程令牌：${server.token}\n令牌仅本进程有效，请勿分享。`);
let closing=false;const close=async()=>{if(closing)return;closing=true;await server.close();};process.once('SIGINT',()=>void close());process.once('SIGTERM',()=>void close());
