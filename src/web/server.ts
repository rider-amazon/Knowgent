import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pageAsset, pagePolicy } from './page-assets.ts';
import { selectWorkspaceFolder } from './folder-picker.ts';
import { ApplicationError } from '../application/errors.ts';
import type { TeachingBackend } from '../application/backend.ts';

export async function startBackendServer(backend:TeachingBackend,options:{port?:number;token?:string;requireToken?:boolean;selectFolder?:(initialPath:string)=>Promise<string|null>}={}) {
  const token=options.token??randomBytes(32).toString('base64url');
  const requireToken=options.requireToken??true;
  const streams=new Set<import('node:http').ServerResponse>();let port=0,selectingFolder=false;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    const host=`127.0.0.1:${port}`, origin=`http://${host}`;
    const deny=()=>{res.writeHead(403);res.end('{"error":"FORBIDDEN"}');};
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==origin)||req.headers['sec-fetch-site']==='cross-site'){deny();return;}
    let url:URL;
    try{url=new URL(req.url??'/',origin);}catch{res.writeHead(400);res.end();return;}
    if(url.origin!==origin){deny();return;}
    if(req.method==='GET'||req.method==='HEAD'){
      const asset=pageAsset(url.pathname);
      if(asset){try{const body=await readFile(asset.file);res.setHeader('Cache-Control',asset.cache);res.setHeader('Content-Security-Policy',pagePolicy);res.setHeader('Referrer-Policy','no-referrer');res.writeHead(200,{'Content-Type':asset.mime});res.end(req.method==='HEAD'?undefined:body);}catch{res.writeHead(404);res.end();}return;}
    }
    if(requireToken){
      const authorized=req.headers.authorization??'',expected=`Bearer ${token}`;
      if(Buffer.byteLength(authorized)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(authorized),Buffer.from(expected))){deny();return;}
    }
    if(req.method==='GET'&&url.pathname==='/api/events'){
      const after=Number(url.searchParams.get('after')??0);if(!Number.isSafeInteger(after)||after<0){res.writeHead(400);res.end();return;}
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});streams.add(res);
      let snapshotSent=false;const buffer:import('../application/backend.ts').BackendEvent[]=[];
      const write=(event:import('../application/backend.ts').BackendEvent)=>{res.write(`id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`);};
      const unsubscribe=backend.subscribe(event=>{if(!snapshotSent)buffer.push(event);else write(event);});
      const heartbeat=setInterval(()=>res.write(': heartbeat\n\n'),15000);res.once('close',()=>{clearInterval(heartbeat);unsubscribe();streams.delete(res);});
      const state=await backend.query({type:'backend.state',after});if(res.destroyed)return;res.write(`event: snapshot\ndata: ${JSON.stringify(state)}\n\n`);
      const sequence=(state as {data?:{sequence:number}}).data?.sequence??0;snapshotSent=true;for(const event of buffer)if(event.sequence>sequence)write(event);
      return;
    }
    if(req.method!=='POST'||!['/api/command','/api/query','/api/workspace/select-folder'].includes(url.pathname)||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(404);res.end();return;}
    try{
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>1024*1024){res.writeHead(413);res.end();return;}chunks.push(chunk);}
      const input:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      let result:unknown;
      if(url.pathname==='/api/workspace/select-folder'){
        try{
          if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='initialPath'))throw new ApplicationError('INVALID_INPUT','文件夹选择参数不正确。');
          const initialPath=(input as {initialPath?:unknown}).initialPath??'';
          if(typeof initialPath!=='string'||initialPath.length>4096||initialPath.includes('\0'))throw new ApplicationError('INVALID_INPUT','起始文件夹路径不正确。');
          if(selectingFolder)throw new ApplicationError('CONFLICT','文件夹选择窗口已经打开，请先完成选择。');
          selectingFolder=true;
          try{
            const path=await (options.selectFolder??selectWorkspaceFolder)(initialPath);
            result=path===null?{ok:true,data:{path:null}}:await backend.query({type:'workspace.browse',path});
          }finally{selectingFolder=false;}
        }catch(error){result={ok:false,error:{code:error instanceof ApplicationError?error.code:'RUNTIME_ERROR',message:error instanceof ApplicationError?error.message:'无法选择文件夹，请手动输入路径。'}};}
      }else result=url.pathname==='/api/command'?await backend.execute(input):await backend.query(input);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(result));
    }catch{if(!res.headersSent)res.writeHead(400,{'Content-Type':'application/json'});res.end('{"error":"INVALID_REQUEST"}');}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',()=>resolve());});
  port=(server.address() as import('node:net').AddressInfo).port;
  return {url:`http://127.0.0.1:${port}`,token,async close(){for(const s of streams)s.end();server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await backend.dispose();}};
}
