import { realpath, stat, readFile, readdir } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname, join } from 'node:path';
import { ApplicationError } from '../application/errors.ts';

export const inside=(root:string,file:string)=>{const rel=relative(root,file);return rel===''||(!rel.startsWith('..')&&!isAbsolute(rel));};
export async function resolvedFile(path:string,workspace:string):Promise<string>{return realpath(isAbsolute(path)?path:resolve(workspace,path));}
const textTypes=new Set(['.txt','.md','.json','.ts','.js','.py','.csv','.html','.css','.yaml','.yml','.xml','.toml','.ini','.sql','.mjs','.c','.cpp','.h','.java','.rs','.sh','.ps1','.log']);
export async function extract(file:string):Promise<{text:string;path:string}> {
  const s=await stat(file);if(!s.isFile()||s.size>10*1024*1024)throw new ApplicationError('NOT_SUPPORTED','只读取10MB以内的单个普通文件。');
  if(extname(file).toLowerCase()==='.pdf') {
    const {PDFParse}=await import('pdf-parse');
    const parser=new PDFParse({data:new Uint8Array(await readFile(file))});
    try{const result=await parser.getText();const text=result.pages.map(page=>page.text).join('\n');if(!text.trim())throw new ApplicationError('NOT_SUPPORTED','扫描PDF没有可提取正文；当前不提供OCR。');return {path:file,text:text.slice(0,100000)};}finally{await parser.destroy();}
  }
  if(!textTypes.has(extname(file).toLowerCase()))throw new ApplicationError('NOT_SUPPORTED','此类型不支持模型文本读取；不会把图片或二进制冒充正文，也不会切换模型。');
  const data=await readFile(file);if(data.includes(0))throw new ApplicationError('NOT_SUPPORTED','检测到二进制数据。');
  return {path:file,text:new TextDecoder('utf-8',{fatal:true}).decode(data).slice(0,100000)};
}
export async function tree(workspace:string,directory:string):Promise<{name:string;directory:boolean}[]> {
  const root=await realpath(workspace), target=await resolvedFile(directory,root);
  if(!inside(root,target))throw new ApplicationError('FORBIDDEN','目录位于工作区外。');
  const entries=await readdir(target,{withFileTypes:true});const result=[];
  for(const e of entries.slice(0,1000)){const actual=await realpath(join(target,e.name)).catch(()=>undefined);if(actual&&inside(root,actual))result.push({name:e.name,directory:e.isDirectory()});}
  return result;
}
