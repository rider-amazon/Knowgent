import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {TeachingBackend} from '../../src/application/backend.ts';
import {startBackendServer} from '../../src/web/server.ts';

// Independent fixture data and browser profile. No paid model requests.
const root=await mkdtemp(join(tmpdir(),'knowgent-menu-ui-'));
const backend=new TeachingBackend(join(root,'data'));
const command=async input=>{const result=await backend.execute(input);assert.ok(result.ok,JSON.stringify(result));return result.data;};
const main=(await command({type:'session.open-main',courseId:'demo'})).session;
const other=(await command({type:'session.open-main',courseId:'demo'})).session;
const teacher=(await command({type:'session.open-teacher',courseId:'demo',nodeId:'loop'})).session;
const side=(await command({type:'session.open-side',sourceSessionId:main.id})).session;
const service=await startBackendServer(backend,{token:'fixture-session-menu-ui'});
const profile=join(root,'browser');await mkdir(profile);
const browser=spawn(process.env.KNOWGENT_TEST_BROWSER??'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
  '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank',
],{windowsHide:true,stdio:'ignore'});
let socket;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(fn,label){for(let i=0;i<100;i++){const value=await fn();if(value)return value;await wait(100);}throw new Error(`Timeout: ${label}`);}
try{
  let browserFailure;browser.on('error',error=>browserFailure=error);
  const port=await eventually(async()=>{if(browserFailure)throw browserFailure;return (await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>''))?.split('\n')[0];},'browser start');
  const pages=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let sequence=0;const calls=new Map(),errors=[];
  socket.onmessage=e=>{const result=JSON.parse(e.data);if(result.method==='Runtime.exceptionThrown')errors.push(result.params.exceptionDetails.text);if(result.id){const callback=calls.get(result.id);calls.delete(result.id);result.error?callback.reject(result.error):callback.resolve(result.result);}};
  const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;calls.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  await call('Runtime.enable');await call('Page.enable');await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate',{url:service.url});await eventually(()=>evaluate(`!!document.querySelector('[aria-label="本进程令牌"]')`),'connection dialog');
  await evaluate(`document.querySelector('[aria-label="本进程令牌"]').value='fixture-session-menu-ui';[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='连接工作台').click();`);
  await eventually(()=>evaluate(`document.querySelectorAll('.session-link').length>=3&&!document.querySelector('#dialog').open`),'course list');
  const row=text=>`[...document.querySelectorAll('.session-link')].find(b=>b.textContent===${JSON.stringify(text)})`;
  async function menu(text){await evaluate(`{const row=${row(text)};if(!row)throw Error('Missing row');row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:1275,clientY:895}));}`);await eventually(()=>evaluate(`!!document.querySelector('[role="menu"]')`),'menu');}
  async function action(text){await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent===${JSON.stringify(text)}).click()`);}
  await evaluate(`${row('主教学')}.click()`);await eventually(()=>evaluate(`!!document.querySelector('[aria-label="教学消息"]')`),'main opened');
  await evaluate(`{const input=document.querySelector('[aria-label="教学消息"]');input.value='未发送草稿';input.dispatchEvent(new Event('input',{bubbles:true}));}`);
  await menu('主教学');assert.deepEqual(await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map(b=>b.textContent)`),['重命名','置顶','删除对话']);
  assert.ok(await evaluate(`{const r=document.querySelector('[role="menu"]').getBoundingClientRect();r.right<=innerWidth&&r.bottom<=innerHeight;}`));
  await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);assert.ok(await evaluate(`!document.querySelector('[role="menu"]')`));
  await evaluate(`${row('主教学')}.dispatchEvent(new KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true}));`);
  await action('重命名');await evaluate(`document.querySelector('[aria-label="对话名称"]').value='主线测试';[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='保存').click()`);
  await eventually(()=>evaluate(`!!${row('主线测试')}&&document.querySelector('.chat-heading h2')?.textContent==='主线测试'`),'renamed list and heading');
  assert.equal(await evaluate(`document.querySelector('[aria-label="教学消息"]').value`),'未发送草稿');
  await menu('主教学(2)');await action('置顶');await eventually(()=>evaluate(`document.querySelector('.course-group .session-link')?.textContent==='主教学(2)'&&!!document.querySelector('.session-pin')`),'pin sort');
  await menu('主教学(2)');await action('取消置顶');await eventually(()=>evaluate(`!document.querySelector('.session-pin')`),'unpin');
  await menu('主线测试');await action('删除对话');await evaluate(`[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='取消').click()`);assert.ok(await evaluate(`!!${row('主线测试')}`));
  await evaluate(`document.querySelector('.node-group-title').click()`);await menu('教学会话(1)');await action('删除对话');
  await evaluate(`[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='删除对话').click()`);
  await eventually(()=>evaluate(`!${row('教学会话(1)')}`),'teacher removed');assert.deepEqual(backend.store.conversation(teacher.id),[]);
  await evaluate(`document.querySelector('[aria-label="设置"]').click()`);await eventually(()=>evaluate(`!!document.querySelector('[aria-label="明暗模式"]')`),'settings');
  await evaluate(`document.querySelector('[aria-label="明暗模式"]').value='dark';[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='保存设置').click()`);
  await eventually(()=>evaluate(`document.documentElement.dataset.theme==='dark'`),'dark theme');
  await evaluate(`[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='关闭').click()`);await menu('主线测试');
  const screenshot=await call('Page.captureScreenshot',{format:'png'});const output=join(process.cwd(),'.teacher-agent','previews');await mkdir(output,{recursive:true});await writeFile(join(output,'session-context-menu-dark.png'),Buffer.from(screenshot.data,'base64'));
  await evaluate(`[...document.querySelectorAll('.session-link')].find(b=>b.textContent.startsWith('侧聊')).click()`);await menu('主线测试');
  await action('删除对话');await evaluate(`[...document.querySelectorAll('#dialog button')].find(b=>b.textContent==='删除对话').click()`);await eventually(()=>evaluate(`!${row('主线测试')}`),'main removed');
  await eventually(()=>evaluate(`document.querySelector('.side .chat-heading-text p')?.textContent.includes('已删除')`),'live side source marked deleted');
  assert.ok(backend.store.sessions().some(s=>s.view.id===side.id));assert.ok(backend.store.course('demo'));assert.equal(errors.length,0,JSON.stringify(errors));
  console.log('Browser checks passed: context menu, edge positioning, rename/title/draft, pin/unpin ordering, cancel/delete teacher and main, dark theme, independent side retention.');
  console.log(join(output,'session-context-menu-dark.png'));
}finally{
  socket?.close();browser.kill();await service.close();
  for(let i=0;i<30&&browser.exitCode===null;i++)await wait(100);
  if(dirname(resolve(root))===resolve(tmpdir())&&basename(root).startsWith('knowgent-menu-ui-'))await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
