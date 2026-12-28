import { join } from 'node:path';
import { readFile, writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SqliteLearningStore } from '../adapters/sqlite-learning-store.ts';
import type { ModelSelection } from './planning-ports.ts';
import { configuredModel, createModelRuntime, MODEL_PROTOCOLS, normalizeBaseUrl } from '../adapters/pi-model.ts';
import { runWebSearch, runWebFetch, type SearchProvider, type SearchSettings } from '../adapters/web-search.ts';
import { ApplicationError } from './errors.ts';
export type PermissionMode='strict'|'auto'|'turbo';
export interface Settings {themeStyle:'vercel'|'caffeine';theme:'system'|'light'|'dark';concurrency:number;permissionMode?:PermissionMode;model?:ModelSelection;search?:SearchSettings;revision:number}
export type SettingsProvider='custom'|'deepseek'|'groq'|'glm'|'modelscope';
const SEARCH_PROVIDERS:readonly SearchProvider[]=['none','exa','tavily','bocha','searxng'];
function supportedProvider(provider:string):asserts provider is SettingsProvider {
  if(!['custom','deepseek','groq','glm','modelscope'].includes(provider))throw new ApplicationError('NOT_SUPPORTED','不支持的模型供应商配置。');
}
function modelscopeConnectionFailure(message=''){
  const http=message.match(/\b[45]\d{2}\b/)?.[0];
  const reasons:Record<string,string>={
    '400':'魔搭请求参数或模型能力不兼容，请检查所选模型。',
    '401':'魔搭认证失败，请检查访问令牌是否有效。',
    '402':'魔搭积分或额度不足，请检查账户用量。',
    '403':'魔搭拒绝访问，请检查账户绑定、认证及模型权限。',
    '404':'魔搭模型或接口不可用，请确认模型仍在服务列表中。',
    '429':'魔搭请求受限，请检查积分、每日额度、频率及并发限制。',
    '500':'魔搭服务异常，请稍后重试。',
    '502':'魔搭上游服务异常，请稍后重试。',
    '503':'魔搭模型服务暂不可用，请稍后重试。',
    '504':'魔搭上游响应超时，请稍后重试。',
  };
  return `${(http&&reasons[http])||'魔搭连接测试失败，请检查网络、访问令牌和模型权限。'}${http?`（HTTP ${http}）`:''}`;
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
  get():Settings{return {themeStyle:'vercel',permissionMode:'auto',search:{provider:'none'},...(this.store.object<Settings>('settings','global') ?? {theme:'system',concurrency:2,revision:0})};}
  private async auth():Promise<Record<string,unknown>>{try{return JSON.parse(await readFile(join(this.root,'auth.json'),'utf8'));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {};throw new Error('认证文件无法读取。');}}
  private readAuthKey(auth:Record<string,unknown>,key:string):string|undefined{
    const entry=auth[key] as {key?:unknown}|undefined;
    return typeof entry?.key==='string'&&entry.key.trim()?entry.key.trim():undefined;
  }
  async view(){
    const auth=await this.auth(),settings=this.get();
    const keyConfiguredByProvider={custom:Boolean(auth.custom),deepseek:Boolean(auth.deepseek),groq:Boolean(auth.groq),glm:Boolean(auth.glm)||Boolean(process.env.ZHIPU_API_KEY),modelscope:Boolean(auth.modelscope)||Boolean(process.env.MODELSCOPE_API_KEY)};
    const searchKeyConfiguredByProvider={
      exa:Boolean(this.readAuthKey(auth,'search:exa'))||Boolean(process.env.EXA_API_KEY),
      tavily:Boolean(this.readAuthKey(auth,'search:tavily'))||Boolean(process.env.TAVILY_API_KEY),
      bocha:Boolean(this.readAuthKey(auth,'search:bocha'))||Boolean(process.env.BOCHA_API_KEY),
    };
    const activeProvider=settings.model?.provider as SettingsProvider|undefined;
    const keyConfigured=activeProvider?Boolean(keyConfiguredByProvider[activeProvider]):(keyConfiguredByProvider.custom||keyConfiguredByProvider.deepseek);
    return {...settings,keyConfigured,keyConfiguredByProvider,searchKeyConfiguredByProvider};
  }
  async webSearch(query:string,count?:number,signal?:AbortSignal){
    const search=this.get().search;
    const provider=search?.provider??'none';
    if(provider==='none')throw new ApplicationError('MODEL_NOT_CONFIGURED','尚未启用联网搜索，请在设置页选择搜索引擎（Exa / Tavily / 博查 / SearXNG）。');
    const auth=await this.auth();
    const envKey=provider==='exa'?process.env.EXA_API_KEY:provider==='tavily'?process.env.TAVILY_API_KEY:provider==='bocha'?process.env.BOCHA_API_KEY:undefined;
    const apiKey=provider==='searxng'?undefined:(this.readAuthKey(auth,`search:${provider}`)??envKey);
    const baseUrl=search?.baseUrl||(provider==='searxng'?process.env.SEARXNG_URL:undefined);
    return runWebSearch(provider,query,{apiKey,baseUrl,count,signal});
  }
  async webFetch(url:string,signal?:AbortSignal){return runWebFetch(url,signal);}
  private catalog(){return createModelRuntime(this.root);}
  async models(provider:SettingsProvider='deepseek'){
    supportedProvider(provider);
    if(provider==='custom')return [];
    return (await this.catalog()).getModels(provider).map(model=>({id:model.id,name:model.name}));
  }
  async update(revision:number,patch:Partial<Settings>,apiKey?:string,apiKeyProvider?:SettingsProvider,searchApiKey?:string,searchApiKeyProvider?:Exclude<SearchProvider,'none'|'searxng'>):Promise<Settings>{
    if(this.updating)throw new ApplicationError('BUSY','设置正在保存。');this.updating=true;
    try {
    const before=this.get();if(before.revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(patch.concurrency!==undefined&&(!Number.isInteger(patch.concurrency)||patch.concurrency<1||patch.concurrency>16))throw new ApplicationError('INVALID_INPUT','并发数应为1至16的整数。');
    if(patch.theme!==undefined&&!['system','light','dark'].includes(patch.theme))throw new ApplicationError('INVALID_INPUT','主题无效。');
    if(patch.themeStyle!==undefined&&!['vercel','caffeine'].includes(patch.themeStyle))throw new ApplicationError('INVALID_INPUT','主题风格无效。');
    if(patch.permissionMode!==undefined&&!['strict','auto','turbo'].includes(patch.permissionMode))throw new ApplicationError('INVALID_INPUT','权限模式无效。');
    let normalizedSearch=patch.search;
    if(patch.search){
      if(!SEARCH_PROVIDERS.includes(patch.search.provider))throw new ApplicationError('INVALID_INPUT','不支持的搜索引擎。');
      const trimmedUrl=patch.search.baseUrl?.trim();
      normalizedSearch={provider:patch.search.provider,...(trimmedUrl?{baseUrl:normalizeBaseUrl(trimmedUrl)}:{})};
    }
    let normalizedModel=patch.model;
    if(patch.model){
      supportedProvider(patch.model.provider);
      if(patch.model.provider==='custom'||patch.model.api||patch.model.baseUrl){
        if(!patch.model.api||!MODEL_PROTOCOLS.includes(patch.model.api))throw new ApplicationError('INVALID_INPUT','请选择有效的模型协议。');
        if(!patch.model.baseUrl?.trim())throw new ApplicationError('INVALID_INPUT','请填写 API Base URL。');
        if(!patch.model.model?.trim())throw new ApplicationError('INVALID_INPUT','请填写模型名称。');
        normalizedModel={provider:patch.model.provider,model:patch.model.model.trim(),api:patch.model.api,baseUrl:normalizeBaseUrl(patch.model.baseUrl)};
      }else{
        if(!(await this.catalog()).getModel(patch.model.provider,patch.model.model))throw new ApplicationError('MODEL_NOT_CONFIGURED','所选供应商的本地目录中没有此模型。');
      }
    }
    if(apiKeyProvider&&(!apiKey||(patch.model&&apiKeyProvider!==patch.model.provider)))throw new ApplicationError('INVALID_INPUT','密钥必须对应所选供应商。');
    if(this.get().revision!==revision)throw new ApplicationError('CONFLICT','设置已更新。');
    if(apiKey!==undefined||searchApiKey!==undefined){
      const auth=await this.auth();
      if(apiKey!==undefined){
        if(!apiKey.trim()||apiKey.length>4096)throw new ApplicationError('INVALID_INPUT','密钥格式无效。');
        const provider=apiKeyProvider??patch.model?.provider??'custom';supportedProvider(provider);
        auth[provider]={type:'api_key',key:apiKey.trim()};
      }
      if(searchApiKey!==undefined){
        if(!searchApiKey.trim()||searchApiKey.length>4096)throw new ApplicationError('INVALID_INPUT','搜索 API Key 格式无效。');
        const sp=searchApiKeyProvider??(normalizedSearch?.provider&&['exa','tavily','bocha'].includes(normalizedSearch.provider)?normalizedSearch.provider as 'exa'|'tavily'|'bocha':undefined);
        if(!sp)throw new ApplicationError('INVALID_INPUT','请指定搜索密钥对应的搜索引擎。');
        auth[`search:${sp}`]={type:'api_key',key:searchApiKey.trim()};
      }
      await mkdir(this.root,{recursive:true});
      const stage=join(this.root,`.auth-${randomUUID()}.tmp`);await writeFile(stage,JSON.stringify(auth),{mode:0o600,flag:'wx'});
      try{await rename(stage,join(this.root,'auth.json'));}finally{await unlink(stage).catch(()=>{});}
    }
    const value:Settings={...before,...patch,...(normalizedModel?{model:normalizedModel}:{}),...(normalizedSearch?{search:normalizedSearch}:{}),revision:revision+1};this.store.put('settings','global','',value);return value;
    } finally {this.updating=false;}
  }
  async test(selected:ModelSelection|undefined,apiKey?:string){
    if(!selected)throw new ApplicationError('MODEL_NOT_CONFIGURED','请先选择模型并保存设置。');
    const {runtime,model}=await configuredModel(this.root,selected,apiKey);
    const response=await runtime.completeSimple(model,{messages:[
      {role:'system',content:'You are a teaching assistant. Reply briefly.',timestamp:Date.now()},
      {role:'user',content:'Reply OK.',timestamp:Date.now()},
    ]},{apiKey:apiKey?.trim()||undefined,maxTokens:['custom','glm','modelscope'].includes(selected.provider)?64:16,signal:AbortSignal.timeout(selected.provider==='modelscope'?60000:selected.provider==='glm'||selected.provider==='custom'?30000:15000)});
    if(response.stopReason==='aborted')throw new ApplicationError('RUNTIME_ERROR','连接测试超时或已中断。');
    if(response.stopReason==='error'){
      const http=response.errorMessage?.match(/\b[45]\d{2}\b/)?.[0];
      throw new ApplicationError('RUNTIME_ERROR',selected.provider==='glm'?glmConnectionFailure(response.errorMessage):selected.provider==='modelscope'?modelscopeConnectionFailure(response.errorMessage):`连接测试失败${http?`（HTTP ${http}）`:''}，请检查协议、Base URL、模型名称、API Key 或网络。`);
    }
    if(selected.provider==='glm'&&(response.stopReason!=='stop'||!response.content.some(c=>c.type==='text'&&c.text.trim())))throw new ApplicationError('RUNTIME_ERROR','GLM 未返回完整文本，连接测试未通过，请重试或检查模型权限。');
    if(selected.provider==='modelscope'&&(response.stopReason!=='stop'||!response.content.some(c=>c.type==='text'&&c.text.trim())))throw new ApplicationError('RUNTIME_ERROR','魔搭模型未返回完整文本，连接测试未通过，请重试或检查模型能力。');
    return {connected:true,model:selected,usage:response.usage};
  }
}
