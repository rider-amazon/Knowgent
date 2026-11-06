import { TeachingBackend } from '../../src/application/backend.ts';
globalThis.fetch=async()=>{throw new Error('Real network forbidden');};
const backend=new TeachingBackend(process.argv[2]);
try{console.log(JSON.stringify({instanceId:backend.instanceId,conversation:await backend.query({type:'conversation.get',sessionId:process.argv[3]}),tasks:backend.scheduler.list(),course:backend.store.course(process.argv[4])}));}finally{await backend.dispose();}
