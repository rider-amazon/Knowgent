import { Type } from 'typebox';
import { CommandSchema, QuerySchema } from './contracts.ts';
import { CanvasSchema } from '../domain/route-editor.ts';
const id=Type.String({minLength:1,maxLength:4000,pattern:'\\S'}), text=Type.String({minLength:1,maxLength:20000,pattern:'\\S'}), rev=Type.Integer({minimum:0}), opt={additionalProperties:false};
const req={requestId:Type.Optional(id)};
const target=Type.Union([Type.Literal('draft'),Type.Literal('proposal')]);
const choices=Type.Record(Type.String(),Type.Union([Type.Literal('keep'),Type.Literal('revalidate')]));
const settingsProvider=Type.Union([Type.Literal('custom'),Type.Literal('deepseek'),Type.Literal('groq'),Type.Literal('glm'),Type.Literal('modelscope')]);
const modelProtocol=Type.Union([Type.Literal('openai-completions'),Type.Literal('openai-responses'),Type.Literal('anthropic-messages'),Type.Literal('google-generative-ai')]);
const modelSelection=Type.Object({provider:settingsProvider,model:id,api:Type.Optional(modelProtocol),baseUrl:Type.Optional(id)},opt);
const apiKey=Type.String({minLength:1,maxLength:4096,pattern:'\\S'});
export const BackendCommandSchema=Type.Union([CommandSchema,
  Type.Object({...req,type:Type.Literal('teaching.create'),title:text,workspace:id},opt),
  Type.Object({...req,type:Type.Literal('editor.save'),courseId:id,target,expectedRevision:rev,canvas:CanvasSchema},opt),
  Type.Object({...req,type:Type.Literal('editor.move'),courseId:id,target,expectedRevision:rev,direction:Type.Union([Type.Literal(-1),Type.Literal(1)])},opt),
  Type.Object({...req,type:Type.Literal('route.save-formal'),courseId:id,expectedVersion:rev,canvas:CanvasSchema,choices},opt),
  Type.Object({...req,type:Type.Literal('proposal.confirm'),courseId:id,expectedVersion:rev,expectedRevision:rev,choices,confirm:Type.Literal(true)},opt),
  Type.Object({...req,type:Type.Literal('proposal.reject'),courseId:id,expectedRevision:rev},opt),
  Type.Object({...req,type:Type.Literal('layout.save'),courseId:id,expectedRevision:rev,value:Type.Record(Type.String(),Type.Unknown())},opt),
  Type.Object({...req,type:Type.Literal('queue.edit'),taskId:id,expectedRevision:rev,text},opt),
  Type.Object({...req,type:Type.Literal('queue.cancel'),taskId:id,expectedRevision:rev},opt),
  Type.Object({...req,type:Type.Literal('queue.resume'),sessionId:id},opt),
  Type.Object({...req,type:Type.Literal('run.stop'),sessionId:id},opt),
  Type.Object({...req,type:Type.Literal('task.retry'),taskId:id,confirm:Type.Literal(true)},opt),
  Type.Object({...req,type:Type.Literal('file.authorize'),sessionId:id,path:id,confirmExternal:Type.Optional(Type.Boolean()),confirm:Type.Literal(true)},opt),
  Type.Object({...req,type:Type.Literal('file.revoke'),sessionId:id,path:id},opt),
  Type.Object({...req,type:Type.Literal('message.attach'),sessionId:id,text,files:Type.Array(id,{minItems:1,maxItems:10})},opt),
  Type.Object({...req,type:Type.Literal('settings.update'),expectedRevision:rev,patch:Type.Object({themeStyle:Type.Optional(Type.Union([Type.Literal('vercel'),Type.Literal('caffeine')])),theme:Type.Optional(Type.Union([Type.Literal('system'),Type.Literal('light'),Type.Literal('dark')])),concurrency:Type.Optional(Type.Integer({minimum:1,maximum:16})),model:Type.Optional(modelSelection)},opt),apiKey:Type.Optional(apiKey),apiKeyProvider:Type.Optional(settingsProvider)},opt),
  Type.Object({...req,type:Type.Literal('settings.test'),confirm:Type.Literal(true),draft:Type.Optional(Type.Object({selection:modelSelection,apiKey:Type.Optional(apiKey)},opt))},opt),
  Type.Object({...req,type:Type.Literal('teaching.rename'),courseId:id,title:Type.String({minLength:1,maxLength:100,pattern:'\\S'})},opt),
  Type.Object({...req,type:Type.Literal('teaching.delete'),courseId:id,confirm:Type.Literal(true)},opt),
  Type.Object({...req,type:Type.Literal('session.rename'),sessionId:id,name:Type.String({minLength:1,maxLength:100,pattern:'\\S'})},opt),
  Type.Object({...req,type:Type.Literal('session.pin'),sessionId:id,pinned:Type.Boolean()},opt),
  Type.Object({...req,type:Type.Literal('session.delete'),sessionId:id,confirm:Type.Literal(true)},opt),
  Type.Object({...req,type:Type.Literal('side.delete'),sessionId:id,confirm:Type.Literal(true)},opt),
]);
export const BackendQuerySchema=Type.Union([QuerySchema,
  Type.Object({...req,type:Type.Literal('teacher.prepare'),courseId:id,nodeId:Type.Optional(id)},opt),
  Type.Object({...req,type:Type.Literal('workspace.browse'),path:id},opt),
  Type.Object({...req,type:Type.Literal('editor.get'),courseId:id,target},opt),
  Type.Object({...req,type:Type.Literal('layout.get'),courseId:id},opt),
  Type.Object({...req,type:Type.Literal('route.diff'),courseId:id},opt),
  Type.Object({...req,type:Type.Literal('task.list'),sessionId:Type.Optional(id)},opt),
  Type.Object({...req,type:Type.Literal('settings.get')},opt),
  Type.Object({...req,type:Type.Literal('settings.models'),provider:Type.Optional(settingsProvider)},opt),
  Type.Object({...req,type:Type.Literal('file.grants'),sessionId:id},opt),
  Type.Object({...req,type:Type.Literal('card.list'),sessionId:id},opt),
  Type.Object({...req,type:Type.Literal('file.read'),sessionId:id,path:id},opt),
  Type.Object({...req,type:Type.Literal('file.tree'),courseId:id,path:Type.Optional(id)},opt),
  Type.Object({...req,type:Type.Literal('file.preview'),courseId:id,path:id},opt),
  Type.Object({...req,type:Type.Literal('backend.state'),after:Type.Optional(rev)},opt),
]);
