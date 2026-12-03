import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import type { ModelSelection } from './planning-ports.ts';
import { configuredModel } from '../adapters/pi-model.ts';
import { ApplicationError } from './errors.ts';
export interface Settings {themeStyle:'vercel'|'caffeine';theme:'system'|'light'|'dark';concurrency:number;model?:ModelSelection;revision:number}
export type SettingsProvider='deepseek'|'groq';
function supportedProvider(provider:string):asserts provider is SettingsProvider {
  if(provider!=='deepseek'&&provider!=='groq')throw new ApplicationError('NOT_SUPPORTED','网页设置只支持 DeepSeek 和 Groq。');
}
export class LocalSettings {
  private updating=false;
  private readonly store:SqliteLearningStore;private readonly root:string;
  constructor(store:SqliteLearningStore,root:string){this.store=store;this.root=root;}
  get():Settings{return {themeStyle:'vercel',...(this.store.object<Settings>('settings','global') ?? {theme:'system',concurrency:2,revision:0})};}
  private async auth():Promise<Record<string,unknown>>{try{return JSON.parse(await readFile(join(this.root,'auth.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {};throw new Error('认证文件无法读取。');}}
  async view(){
    const auth=await this.auth(),settings=this.get();
    const keyConfiguredByProvider={deepseek:Boolean(auth.deepseek),groq:Boolean(auth.groq)};
    return {...settings,keyConfigured:keyConfiguredByProvider.deepseek,keyConfiguredByProvider};
  }
  private catalog(){return ModelRuntime.create({authPath:join(this.root,'auth.json'),modelsPath:join(this.root,'models.json'),allowModelNetwork:false,refreshOnCreate:false});}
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
    ]},{apiKey,maxTokens:16,signal:AbortSignal.timeout(15000)});
    if(response.stopReason==='aborted')throw new ApplicationError('RUNTIME_ERROR','连接测试超时或已中断。');
    if(response.stopReason==='error')throw new ApplicationError('RUNTIME_ERROR','连接测试失败，请检查密钥、模型权限或网络。');
    return {connected:true,model:selected,usage:response.usage};
  }
}
