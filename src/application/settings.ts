import { join } from 'node:path';
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import type { ModelSelection } from './planning-ports.ts';
import { configuredModel, createModelRuntime } from '../adapters/pi-model.ts';
import { ApplicationError } from './errors.ts';
export interface Settings {themeStyle:'vercel'|'caffeine';theme:'system'|'light'|'dark';concurrency:number;model?:ModelSelection;revision:number}
export type SettingsProvider='deepseek'|'groq'|'glm';
function supportedProvider(provider:string):asserts provider is SettingsProvider {
  if(provider!=='deepseek'&&provider!=='groq'&&provider!=='glm')throw new ApplicationError('NOT_SUPPORTED','网页设置只支持 DeepSeek、Groq 和 GLM（智谱）。');
}
function glmConnectionFailure(message=''){
  const reasons:Record<string,string>={
    '1000':'智谱认证失败，请检查标准 API Key 是否有效。',
    '1113':'智谱账户余额或资源包不足。',
    '1211':'GLM-4.7-Flash 未向当前账户开放或模型不可用。',
    '1302':'智谱并发上限已达到，请等其他请求结束后重试。',
    '1303':'智谱请求频率已达上限，请稍后重试。',
    '1305':'智谱 GLM-4.7-Flash 当前访问量过大，请稍后重试。',
  };
  const code=Object.keys(reasons).find(c=>new RegExp(`\\b${c}\\b`).test(message));
  if(code)return `${reasons[code]}（智谱错误 ${code}）`;
  const http=message.match(/\b[45]\d{2}\b/)?.[0];
  return `连接测试失败${http?`（HTTP ${http}）`:''}，请检查密钥、模型权限或网络。`;
}
export class LocalSettings {
  private updating=false;
  private readonly store:SqliteLearningStore;private readonly root:string;
  constructor(store:SqliteLearningStore,root:string){this.store=store;this.root=root;}
  get():Settings{return {themeStyle:'vercel',...(this.store.object<Settings>('settings','global') ?? {theme:'system',concurrency:2,revision:0})};}
  private async auth():Promise<Record<string,unknown>>{try{return JSON.parse(await readFile(join(this.root,'auth.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {};throw new Error('认证文件无法读取。');}}
  async view(){
    const auth=await this.auth(),settings=this.get();
    const keyConfiguredByProvider={deepseek:Boolean(auth.deepseek),groq:Boolean(auth.groq),glm:Boolean(auth.glm)||Boolean(process.env.ZHIPU_API_KEY)};
    return {...settings,keyConfigured:keyConfiguredByProvider.deepseek,keyConfiguredByProvider};
  }
  private catalog(){return createModelRuntime(this.root);}
  async models(provider:SettingsProvider='deepseek'){
    supportedProvider(provider);
    return (await this.catalog()).getModels(provider).map(model=>({id:model.id,name:model.name}));
  }
  async update(revision:number,patch:Partial<Settings>,apiKey?:string,apiKeyProvider?:SettingsProvider):Promise<Settings>{
    if(this.updating)throw new ApplicationError('BUSY','设置正在保存。');this.updating=true;
    try {
    const before=this.get();if(before.revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(patch.concurrency!==undefined&&(!Number.isInteger(patch.concurrency)||patch.concurrency<1||patch.concurrency>16))throw new ApplicationError('INVALID_INPUT','并发数应为1至16的整数。');
    if(patch.theme!==undefined&&!['system','light','dark'].includes(patch.theme))throw new ApplicationError('INVALID_INPUT','主题无效。');
    if(patch.themeStyle!==undefined&&!['vercel','caffeine'].includes(patch.themeStyle))throw new ApplicationError('INVALID_INPUT','主题风格无效。');
    if(patch.model){supportedProvider(patch.model.provider);if(!(await this.catalog()).getModel(patch.model.provider,patch.model.model))throw new ApplicationError('MODEL_NOT_CONFIGURED','所选供应商的本地目录中没有此模型。');}
    if(apiKeyProvider&&(!apiKey||(patch.model&&apiKeyProvider!==patch.model.provider)))throw new ApplicationError('INVALID_INPUT','密钥必须对应所选供应商。');
    if(this.get().revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(apiKey!==undefined){
      if(!apiKey.trim()||apiKey.length>4096)throw new ApplicationError('INVALID_INPUT','密钥格式无效。');
      const provider=apiKeyProvider??patch.model?.provider??'deepseek';supportedProvider(provider);
      const auth=await this.auth();auth[provider]={type:'api_key',key:apiKey.trim()};await mkdir(this.root,{recursive:true});
      const stage=join(this.root,`.auth-${randomUUID()}.tmp`);await writeFile(stage,JSON.stringify(auth),{mode:0o600,flag:'wx'});
      try{await rename(stage,join(this.root,'auth.json'));}finally{await unlink(stage).catch(()=>{});}
    }
    const value:Settings={...before,...patch,revision:revision+1};this.store.put('settings','global','',value);return value;
    } finally {this.updating=false;}
  }
  async test(selected:ModelSelection|undefined,apiKey?:string){
    if(!selected)throw new ApplicationError('MODEL_NOT_CONFIGURED','请先选择模型并保存设置。');
    const {runtime,model}=await configuredModel(this.root,selected,apiKey);
    const response=await runtime.completeSimple(model,{messages:[
      {role:'system',content:'You are a teaching assistant. Reply briefly.',timestamp:Date.now()},
      {role:'user',content:'Reply OK.',timestamp:Date.now()},
    ]},{apiKey,maxTokens:selected.provider==='glm'?64:16,signal:AbortSignal.timeout(selected.provider==='glm'?30000:15000)});
    if(response.stopReason==='aborted')throw new ApplicationError('RUNTIME_ERROR','连接测试超时或已中断。');
    if(response.stopReason==='error'){
      throw new ApplicationError('RUNTIME_ERROR',selected.provider==='glm'?glmConnectionFailure(response.errorMessage):'连接测试失败，请检查密钥、模型权限或网络。');
    }
    if(selected.provider==='glm'&&(response.stopReason!=='stop'||!response.content.some(c=>c.type==='text'&&c.text.trim())))throw new ApplicationError('RUNTIME_ERROR','GLM 未返回完整文本，连接测试未通过，请重试或检查模型权限。');
    return {connected:true,model:selected,usage:response.usage};
  }
}
