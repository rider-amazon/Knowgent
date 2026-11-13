import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import type { ModelSelection } from './planning-ports.ts';
import { configuredModel } from '../adapters/pi-model.ts';
import { ApplicationError } from './errors.ts';
export interface Settings {theme:'system'|'light'|'dark';concurrency:number;model?:ModelSelection;revision:number}
export class LocalSettings {
  private updating=false;
  private readonly store:SqliteLearningStore;private readonly root:string;
  constructor(store:SqliteLearningStore,root:string){this.store=store;this.root=root;}
  get():Settings{return this.store.object('settings','global') ?? {theme:'system',concurrency:2,revision:0};}
  private async auth():Promise<Record<string,unknown>>{try{return JSON.parse(await readFile(join(this.root,'auth.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {};throw new Error('认证文件无法读取。');}}
  async view(){return {...this.get(),keyConfigured:Boolean((await this.auth()).deepseek)};}
  async models(){const runtime=await ModelRuntime.create({authPath:join(this.root,'auth.json'),modelsPath:join(this.root,'models.json'),allowModelNetwork:false,refreshOnCreate:false});return runtime.getModels('deepseek').map(model=>({id:model.id,name:model.name}));}
  async update(revision:number,patch:Partial<Settings>,apiKey?:string):Promise<Settings>{
    if(this.updating)throw new ApplicationError('BUSY','设置正在保存。');this.updating=true;
    try {
    const before=this.get();if(before.revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(patch.concurrency!==undefined&&(!Number.isInteger(patch.concurrency)||patch.concurrency<1||patch.concurrency>16))throw new ApplicationError('INVALID_INPUT','并发数应为1至16的整数。');
    if(patch.theme!==undefined&&!['system','light','dark'].includes(patch.theme))throw new ApplicationError('INVALID_INPUT','主题无效。');
    if(patch.model){if(patch.model.provider!=='deepseek')throw new ApplicationError('NOT_SUPPORTED','本设置入口仅支持已确认的DeepSeek。');const runtime=await ModelRuntime.create({authPath:join(this.root,'auth.json'),modelsPath:join(this.root,'models.json'),allowModelNetwork:false,refreshOnCreate:false});if(!runtime.getModel(patch.model.provider,patch.model.model))throw new ApplicationError('MODEL_NOT_CONFIGURED','模型不存在。');}
    if(this.get().revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(apiKey!==undefined){if(!apiKey.trim()||apiKey.length>4096)throw new ApplicationError('INVALID_INPUT','密钥格式无效。');const auth=await this.auth();auth.deepseek={type:'api_key',key:apiKey};await mkdir(this.root,{recursive:true});const stage=join(this.root,`.auth-${randomUUID()}.tmp`);await writeFile(stage,JSON.stringify(auth),{mode:0o600,flag:'wx'});await rename(stage,join(this.root,'auth.json'));}
    const value:Settings={...before,...patch,revision:revision+1};this.store.put('settings','global','',value);return value;
    } finally {this.updating=false;}
  }
  async test(selected:ModelSelection|undefined){if(!selected)throw new ApplicationError('MODEL_NOT_CONFIGURED','请先选择模型。');const {runtime,model}=await configuredModel(this.root,selected);const response=await runtime.completeSimple(model,{messages:[{role:'user',content:'Reply OK.',timestamp:Date.now()}]},{maxTokens:16,signal:AbortSignal.timeout(15000)});if(response.stopReason==='error')throw new ApplicationError('RUNTIME_ERROR','连接测试失败，请检查配置。');return {connected:true,model:selected,usage:response.usage};}
}
