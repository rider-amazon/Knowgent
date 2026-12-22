import {defaultDataRoot} from '../application/data-root.ts';
import { TeachingBackend } from '../application/backend.ts';
import { startBackendServer } from './server.ts';
import { configureNetwork } from '../adapters/network.ts';

await configureNetwork();

const provider=process.env.TEACHER_MODEL_PROVIDER,model=process.env.TEACHER_MODEL_ID;
if(Boolean(provider)!==Boolean(model))throw new Error('provider和model必须同时设置。');
const backend=new TeachingBackend(process.env.TEACHER_DATA_ROOT??defaultDataRoot(),{model:provider&&model?{provider,model}:undefined});
const server=await startBackendServer(backend,{port:Number(process.env.TEACHER_PORT??4317),requireToken:false});
console.log(`本地教学工作台：${server.url}/`);
let closing=false;const close=async()=>{if(closing)return;closing=true;await server.close();};process.once('SIGINT',()=>void close());process.once('SIGTERM',()=>void close());
