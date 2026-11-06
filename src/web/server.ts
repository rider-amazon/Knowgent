import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { TeachingBackend } from '../application/backend.ts';

export async function startBackendServer(backend:TeachingBackend,options:{port?:number;token?:string}={}) {
  const token=options.token??randomBytes(32).toString('base64url');
  const streams=new Set<import('node:http').ServerResponse>();let port=0;
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    const authorized=req.headers.authorization??'',expected=`Bearer ${token}`;
    const host=`127.0.0.1:${port}`, origin=`http://${host}`;
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==origin)||req.headers['sec-fetch-site']==='cross-site'||Buffer.byteLength(authorized)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(authorized),Buffer.from(expected))){res.writeHead(403);res.end('{"error":"FORBIDDEN"}');return;}
    const url=new URL(req.url??'/',origin);
    if(req.method==='GET'&&url.pathname==='/api/events'){
      const after=Number(url.searchParams.get('after')??0);if(!Number.isSafeInteger(after)||after<0){res.writeHead(400);res.end();return;}
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});streams.add(res);
      let snapshotSent=false;const buffer:import('../application/backend.ts').BackendEvent[]=[];
      const write=(event:import('../application/backend.ts').BackendEvent)=>{res.write(`id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`);};
      const unsubscribe=backend.subscribe(event=>{if(!snapshotSent)buffer.push(event);else write(event);});
      const state=await backend.query({type:'backend.state',after});res.write(`event: snapshot\ndata: ${JSON.stringify(state)}\n\n`);
      const sequence=(state as {data?:{sequence:number}}).data?.sequence??0;snapshotSent=true;for(const event of buffer)if(event.sequence>sequence)write(event);
      const heartbeat=setInterval(()=>res.write(': heartbeat\n\n'),15000);req.on('close',()=>{clearInterval(heartbeat);unsubscribe();streams.delete(res);});return;
    }
    if(req.method!=='POST'||!['/api/command','/api/query'].includes(url.pathname)||!req.headers['content-type']?.startsWith('application/json')){res.writeHead(404);res.end();return;}
    try{
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>1024*1024){res.writeHead(413);res.end();return;}chunks.push(chunk);}
      const input:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const result=url.pathname==='/api/command'?await backend.execute(input):await backend.query(input);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(result));
    }catch{if(!res.headersSent)res.writeHead(400,{'Content-Type':'application/json'});res.end('{"error":"INVALID_REQUEST"}');}
  });
  server.requestTimeout=30000;server.headersTimeout=10000;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',()=>resolve());});
  port=(server.address() as import('node:net').AddressInfo).port;
  return {url:`http://127.0.0.1:${port}`,token,async close(){for(const s of streams)s.end();server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));await backend.dispose();}};
}
