let token='';
export function setToken(value){token=value;}
export class ApiError extends Error{
  constructor(message,code){super(message);this.code=code;}
}
async function response(path,options){
  const r=await fetch(path,{...options,cache:'no-store',headers:{Authorization:`Bearer ${token}`,...options?.headers}});
  if(!r.ok)throw new ApiError(r.status===403?'连接令牌无效或后端已重启。':`连接失败 (${r.status})`,r.status===403?'AUTH':'NETWORK');return r;
}
async function json(path,input){
  const r=await response(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  const result=await r.json();if(!result.ok)throw new ApiError(result.error?.message??'操作未成功。',result.error?.code);return result.data;
}
export const selectWorkspaceFolder=initialPath=>json('/api/workspace/select-folder',{initialPath});
export const query=input=>json('/api/query',input);
export const command=input=>json('/api/command',{requestId:crypto.randomUUID(),...input});
export async function consumeEvents(after,signal,accept){
  const res=await response(`/api/events?after=${after}`,{signal});
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();let buffer='';
  try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=value;let end;
    while((end=buffer.indexOf('\n\n'))>=0){const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);const payload=frame.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');if(payload)await accept(frame.startsWith('event: snapshot')?'snapshot':'event',JSON.parse(payload));}
  }}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
