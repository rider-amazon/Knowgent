import { syncBrandTheme } from './brand.js';
import { query,command,setToken,consumeEvents,selectWorkspaceFolder,uploadAttachments } from './api.js';
import { el,icon,ib,btn,badge,field,modal,confirmAction,notice,act,contextMenu,createHeaderFold } from './dom.js';
import { markdown,messageTrace,bytes,pdfPreview,docxPreview,pptxPreview,conceptBadges } from './content.js';
import { routeView,openProposalDecision } from './canvas.js';
import { knownSetView } from './known-set-graph.js';

const read=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}};
const store=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value));}catch{/* storage can be disabled */}};
const key='teacher-workbench-v1';
const empty=()=>({course:null,nav:'chat',tabs:[{id:'slot-0',type:'session',sessionId:null}],active:'slot-0',slot:'slot-0',side:[],sideActive:null,sideOpen:false,leftOpen:true,narrowLeft:false,narrowSide:false,width:270,sideWidth:350,sideMode:'normal',...read('teacher-side-layout',{}),sent:{},drafts:{},collapsed:{},sources:{}});
let ui=empty(),instance=null,sequence=0,controller,connected=false,settings,streaming,refreshTimer;
const courses=new Map(),sessions=new Map(),histories=new Map(),tasks=new Map(),partials=new Map(),courseRoutes=new Map(),routeHistories=new Map(),reports=new Map(),detailsVersion=new Map(),exerciseDrafts=new Map(),exerciseDockState=new Map(),liveRenderTimers=new Map();
const panes=new Map();const paneCleanups={main:null,side:null},renderedIds={main:null,side:null};let navVersion=0,refreshChain=Promise.resolve();
let settingsTaskView;
const narrow=matchMedia('(max-width: 1000px)');
const app=document.querySelector('#app');
const rail=el('nav',{class:'rail','aria-label':'主要导航'}),left=el('aside',{id:'teaching-sidebar',class:'sidebar','aria-label':'教学和资料'}),main=el('main',{id:'main',class:'main',tabindex:'-1'}),right=el('aside',{id:'side-panel',class:'side','aria-label':'侧聊区'});
const tabsEl=el('div',{class:'tabs main-tabs',role:'tablist','aria-label':'主区标签'}),sideTabsEl=el('div',{class:'tabs side-tabs',role:'tablist','aria-label':'侧聊标签',hidden:true}),body=el('div',{class:'main-body'});
const leftToggle=ib('left','收起教学工作台',toggleLeft,{class:'icon-button layout-button','aria-controls':'teaching-sidebar'});
const themeToggle=ib('moon','切换深浅模式',act(toggleTheme),{class:'icon-button layout-button'});
const sideToggle=ib('panel','展开侧聊区',toggleSide,{class:'icon-button layout-button','aria-controls':'side-panel'});
const sideExpand=ib('focus','放大侧聊至中＋右区',toggleSideSize,{class:'icon-button layout-button','aria-controls':'side-panel',hidden:true});
const topTabs=el('div',{class:'top-tabs'},tabsEl,sideTabsEl);
const shellHead=el('header',{class:'topbar'},el('div',{class:'top-crumb'},leftToggle,el('span',{class:'brand-name'},'Knowgent')),topTabs,el('div',{class:'top-status'},el('div',{class:'tool-row panel-controls'},themeToggle,sideExpand,sideToggle)));
const leftGrip=grip('left'),rightGrip=grip('right');
app.append(shellHead,rail,left,leftGrip,main,rightGrip,right);main.append(body);
for(const strip of [tabsEl,sideTabsEl])strip.addEventListener('wheel',e=>{if(Math.abs(e.deltaY)>Math.abs(e.deltaX)&&strip.scrollWidth>strip.clientWidth){e.preventDefault();strip.scrollLeft+=e.deltaY;}},{passive:false});
const save=()=>{if(instance){store(key,{instance,ui});store('teacher-side-layout',{sideMode:ui.sideMode,width:ui.width,sideWidth:ui.sideWidth,leftOpen:ui.leftOpen,sideOpen:ui.sideOpen});}};
const setConnection=ok=>{connected=ok;};
const activeTab=()=>ui.tabs.find(t=>t.id===ui.active);
const sideTab=()=>ui.side.find(t=>t.id===ui.sideActive)??null;
const activeSession=()=>sessions.get(activeTab()?.sessionId);
const sideSession=()=>{const t=sideTab();return t?.type==='session'?sessions.get(t.sessionId):null;};
const taskFor=id=>[...tasks.values()].filter(t=>t.sessionId===id);
const timeLabel=value=>value?new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'早期会话';
const roleText={main:'主教学',teacher:'节点教学',side:'侧聊'};
const taskText={queued:'排队中',running:'生成中',paused:'已暂停',failed:'失败',stopped:'已停止',interrupted:'已中断',succeeded:'已完成',cancelled:'已取消'};
const reportText={pending:'报告已保存 · 待审查',merged:'审查通过 · 已合并',rejected:'审查拒绝 · 未写入',conflict:'版本冲突 · 未写入'};
const moving=t=>['queued','running','paused'].includes(t.status);

function grip(which){
  const handle=el('div',{class:`grip ${which}-grip`,role:'separator','aria-orientation':'vertical','aria-label':which==='left'?'调整左栏宽度':'调整侧聊宽度',tabindex:0});
  const resize=delta=>{const prop=which==='left'?'width':'sideWidth';const max=which==='left'?430:Math.max(520,Math.round(window.innerWidth*.6));ui[prop]=Math.min(max,Math.max(which==='left'?185:250,ui[prop]+delta*(which==='left'?1:-1)));applyWidths();};
  handle.onpointerdown=e=>{let x=e.clientX;app.classList.add('resizing');handle.setPointerCapture(e.pointerId);handle.onpointermove=ev=>{resize(ev.clientX-x);x=ev.clientX;};handle.onlostpointercapture=()=>{handle.onpointermove=null;app.classList.remove('resizing');save();};};
  handle.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();resize(e.key==='ArrowLeft'?-16:16);save();};return handle;
}
function applyWidths(){app.style.setProperty('--left-width',`${ui.width}px`);app.style.setProperty('--right-width',`${ui.sideWidth}px`);}
function renderShell(){
  // Map the former full-width preset to the two independent panel controls.
  if(ui.sideMode==='full'){ui.sideMode='expanded';ui.leftOpen=false;ui.narrowLeft=false;}
  const showLeft=narrow.matches?ui.narrowLeft:ui.leftOpen,showSide=narrow.matches?ui.narrowSide:ui.sideOpen;
  if(!showSide)ui.sideMode='normal';
  const expanded=showSide&&ui.sideMode==='expanded';applyWidths();
  app.classList.toggle('hide-left',!showLeft);app.classList.toggle('hide-side',!showSide);app.classList.toggle('side-expanded',expanded);
  leftGrip.hidden=!showLeft;rightGrip.hidden=!showSide||expanded;
  for(const [button,active,label] of [[leftToggle,showLeft,showLeft?'收起教学工作台':'展开教学工作台'],[sideToggle,showSide,showSide?'收起侧聊区':'展开侧聊区'],[sideExpand,expanded,expanded?'还原侧聊至右区':'放大侧聊至中＋右区']]){
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));button.title=label;button.setAttribute('aria-label',label);
  }
  leftToggle.setAttribute('aria-expanded',String(showLeft));sideToggle.setAttribute('aria-expanded',String(showSide));
  sideExpand.hidden=!showSide;sideExpand.replaceChildren(icon(expanded?'restore':'focus'));
  requestAnimationFrame(()=>{for(const p of panes.values())if(p.root?.isConnected)p.repositionFloat?.();});
}
function toggleLeft(){if(narrow.matches){ui.narrowLeft=!ui.narrowLeft;if(ui.narrowLeft)ui.narrowSide=false;}else ui.leftOpen=!ui.leftOpen;renderShell();save();}
function toggleSide(){ui.sideMode='normal';if(narrow.matches){ui.narrowSide=!ui.narrowSide;if(ui.narrowSide)ui.narrowLeft=false;}else ui.sideOpen=!ui.sideOpen;renderSide();renderShell();save();}
function toggleSideSize(){ui.sideMode=ui.sideMode==='expanded'?'normal':'expanded';renderShell();save();}
narrow.addEventListener('change',renderShell);
function name(s){if(!s)return '会话';if(s.customName)return s.customName;const base=s.displayName??(s.role==='main'?'主教学':s.role==='side'?'侧聊':s.nodeTitle??s.nodeId??'节点教学');return s.role==='main'&&s.displayNumber===1?base:`${base}${s.displayNumber?`(${s.displayNumber})`:''}`;}
function interactionTime(s){
  const jobs=taskFor(s.id),messages=jobs.filter(t=>t.command.type==='message.send');
  const sent=messages.filter(t=>t.submittedAt).map(t=>Date.parse(t.submittedAt));
  // Legacy tasks lack submission timestamps. Finish/review tasks never count as messages.
  const legacy=!sent.length&&(messages.length||!jobs.length)?Date.parse(s.lastUsedAt??'')||0:0;
  return Math.max(0,...sent,ui.sent?.[s.id]??0,legacy);
}
const recent=(a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||interactionTime(b)-interactionTime(a)||(Date.parse(b.createdAt??b.clonedAt??'')||0)-(Date.parse(a.createdAt??a.clonedAt??'')||0);
function touch(s){(ui.sent??={})[s.id]=Date.now();}
function taskStatus(id){const list=taskFor(id);return list.find(t=>t.status==='running')?.status??list.find(t=>t.status==='queued')?.status??list.find(t=>t.status==='paused')?.status;}
function setNav(nav){ui.nav=nav;if(narrow.matches){ui.narrowLeft=true;ui.narrowSide=false;}else ui.leftOpen=true;renderRail();renderLeft();renderShell();save();}
function renderRail(){
  const nav=(glyph,label,active,fn)=>ib(glyph,label,fn,{class:`rail-button${active?' active':''}`,'aria-pressed':active?'true':'false'});
  rail.replaceChildren(el('div',{class:'rail-brand',title:'Knowgent'},icon('logo',36)),ib('plus','新建教学',act(createTeaching),{class:'rail-button create'}),el('div',{class:'rail-divider'}),nav('chat','教学会话',ui.nav==='chat',()=>setNav('chat')),nav('files','工作区文件',ui.nav==='files',()=>setNav('files')),nav('graph','教学节点图',activeTab()?.type==='route',()=>ui.course?openRoute(ui.course,'formal'):notice('先从左侧选择一项教学。')),nav('knownset','概念图谱（Known Set）',activeTab()?.type==='knownset',()=>openKnownSet(ui.course)),el('div',{class:'rail-spacer'}),nav('gear','设置',false,act(showSettings)));
}
function selectCourse(id){ui.course=id;renderLeft();renderTabs();save();}
function renderLeft(){
  const version=++navVersion;
  if(ui.nav==='files'){
    const picker=el('select',{'aria-label':'选择文件所属教学',onchange:e=>selectCourse(e.target.value)},el('option',{value:''},'选择一项教学'),[...courses.values()].map(c=>el('option',{value:c.id,selected:c.id===ui.course},c.title)));
    picker.value=ui.course??'';const tree=el('div',{class:'sidebar-scroll file-tree'},el('p',{class:'muted small'},'载入资料…'));
    left.replaceChildren(el('div',{class:'section-head'},el('div',{},el('p',{class:'eyebrow'},'工作区'),el('h2',{},'文件'))),el('div',{class:'course-picker'},picker),tree);
    const c=courses.get(ui.course);if(!c?.workspace)tree.replaceChildren(el('p',{class:'muted small'},'该教学尚未绑定本地文件夹。'));else loadTree(c.id,'',tree,version);return;
  }
  const scroll=el('div',{class:'sidebar-scroll'}),scrollTop=left.querySelector('.sidebar-scroll')?.scrollTop??0;
  const sorted=[...courses.values()].reverse();
  for(const c of sorted){
    const open=!ui.collapsed[c.id];const group=el('section',{class:`course-group${ui.course===c.id?' current':''}${open?' expanded':''}`});
    const courseSessions=[...sessions.values()].filter(s=>s.courseId===c.id),mains=courseSessions.filter(s=>s.role==='main').sort(recent);
    const groupTitle=el('button',{class:'course-title',type:'button','aria-expanded':open?'true':'false'},el('i',{class:'course-dot','aria-hidden':'true'}),el('span',{},c.title));
    groupTitle.onclick=()=>{
      const nextOpen=!!ui.collapsed[c.id];
      ui.collapsed[c.id]=!nextOpen;ui.course=c.id;
      group.classList.toggle('expanded',nextOpen);
      groupTitle.setAttribute('aria-expanded',nextOpen?'true':'false');
      for(const other of scroll.querySelectorAll('.course-group.current'))if(other!==group)other.classList.remove('current');
      group.classList.add('current');
      renderTabs();save();
    };
    const children=el('div',{class:'course-children'});
    for(const s of mains){children.append(el('div',{class:'session-row'},sessionRow(s)));}
    for(const s of courseSessions.filter(s=>s.role==='side'&&s.sourceRole==='main').sort(recent))children.append(sideRow(s));
    const nodes=new Map();
    for(const route of routeHistories.get(c.id)??[])for(const node of route.nodes)nodes.set(node.id,node);
    for(const s of courseSessions.filter(s=>s.nodeId))if(!nodes.has(s.nodeId))nodes.set(s.nodeId,{id:s.nodeId,title:s.nodeTitle??s.nodeId});
    const formalNodes=courseRoutes.get(c.id)?.nodes??[];
    for(const node of formalNodes)nodes.set(node.id,node);
    const members=node=>courseSessions.filter(s=>s.nodeId===node.id);
    const nodeTime=node=>Math.max(0,...members(node).map(interactionTime));
    for(const node of [...nodes.values()].filter(n=>members(n).length>0).sort((a,b)=>nodeTime(b)-nodeTime(a))){
      const list=members(node).sort(recent),removed=!formalNodes.some(n=>n.id===node.id);
      if(list.length===1&&list[0].role==='teacher'){
        children.append(el('div',{class:'session-row nested'},sessionRow(list[0],node.title,removed)));
        continue;
      }
      const groupId=`node:${c.id}:${node.id}`,expanded=!!ui.sources[groupId];
      const title=el('button',{type:'button',class:'node-group-title','aria-expanded':expanded?'true':'false'},el('i',{class:'node-group-dot','aria-hidden':'true'}),el('span',{class:removed?'removed-node-title':''},node.title));
      const nodeChildren=el('div',{class:'node-children'},...list.map(s=>s.role==='side'?sideRow(s):el('div',{class:'session-row nested'},sessionRow(s))));
      const nodeGroup=el('section',{class:`node-group${expanded?' expanded':''}`,'aria-label':`节点组 ${node.title}`},title,el('div',{class:'node-children-wrap'},nodeChildren));
      title.onclick=()=>{const next=!ui.sources[groupId];ui.sources[groupId]=next;nodeGroup.classList.toggle('expanded',next);title.setAttribute('aria-expanded',next?'true':'false');save();};
      children.append(nodeGroup);
    }
    if(!mains.length)children.append(el('button',{type:'button',class:'session-link open-main',onclick:act(async()=>openSession((await command({type:'session.open-main',courseId:c.id})).session))},icon('plus',14),'打开主教学'));
    const openCourseMenu=e=>contextMenu(groupTitle,e,[
      {label:'重命名',icon:'edit',action:()=>renameTeaching(c)},
      {label:'查看节点图',icon:'graph',action:()=>openRoute(c.id,'formal')},
      {label:'查看概念图谱',icon:'knownset',action:()=>openKnownSet(c.id,'course')},
      {label:'查看课程文件',icon:'files',action:()=>{ui.course=c.id;setNav('files');}},
      {label:'删除整个教学',icon:'trash',danger:true,action:act(async()=>{if(!await confirmAction('永久删除教学？',`将删除「${c.title}」的会话、报告和学习记录，不会删除工作区原始文件。`,'永久删除','danger'))return;await command({type:'teaching.delete',courseId:c.id,confirm:true});removeLocal(c.id);await refreshCatalog();notice('教学已删除');})},
    ]);
    groupTitle.oncontextmenu=openCourseMenu;groupTitle.onkeydown=e=>{if((e.shiftKey&&e.key==='F10')||e.key==='ContextMenu')openCourseMenu(e);};
    group.append(el('div',{class:'course-row'},groupTitle),el('div',{class:'course-children-wrap'},children));
    scroll.append(group);
  }
  if(!sorted.length)scroll.append(el('p',{class:'muted small empty-list'},connected?'还没有教学。从左侧加号开始。':'连接后显示本地教学。'));
  left.replaceChildren(scroll);
  scroll.scrollTop=scrollTop;
}
function sideRow(s){return el('div',{class:'session-row nested'},sessionRow(s),ib('trash',`删除 ${name(s)}`,act(()=>deleteSide(s)),{class:'icon-button row-action'}));}
function sessionRow(s,flatTitle='',removed=false){
  const status=taskStatus(s.id),active=activeSession()?.id===s.id||sideSession()?.id===s.id;
  const label=s.customName??(flatTitle||(s.role==='teacher'?`教学会话${s.displayNumber?`(${s.displayNumber})`:''}`:name(s)));
  const row=el('button',{type:'button',class:`session-link${active?' selected':''}`,title:`${name(s)} · ${timeLabel(s.lastUsedAt??s.clonedAt)}`,onclick:()=>s.role==='side'?openSide(s):openSession(s)},icon(s.role==='side'?'branch':s.role==='main'?'chat':'file',15),el('span',{class:removed?'removed-node-title':''},label),s.pinned?el('i',{class:'session-pin',title:'已置顶','aria-label':'已置顶'},icon('pin',13)):null,status?el('i',{class:`run-dot ${status}`,title:taskText[status],'aria-label':taskText[status]}):null);
  const open=e=>contextMenu(row,e,[{label:'重命名',icon:'edit',action:()=>renameSession(s)},{label:s.pinned?'取消置顶':'置顶',icon:'pin',action:()=>setPinned(s)},{label:'删除对话',icon:'trash',danger:true,action:()=>deleteSession(s)}]);
  row.oncontextmenu=open;row.onkeydown=e=>{if((e.shiftKey&&e.key==='F10')||e.key==='ContextMenu')open(e);};return row;
}
function refreshPresentation(session){
  sessions.set(session.id,session);const history=histories.get(session.id);if(history)history.session=session;
  // Drop rendered headings so all visible titles use the new label; drafts stay in ui.drafts.
  for(const [id,pane] of panes){if(pane.root.isConnected)pane.root.remove();panes.delete(id);}
  renderAll(true);save();
}
async function renameSession(s){
  const input=el('input',{value:name(s),maxlength:100,'aria-label':'对话名称'});
  const saveButton=btn('保存',act(async()=>{const value=input.value.trim();if(!value)throw new Error('对话名称不能为空。');saveButton.disabled=true;try{const result=await command({type:'session.rename',sessionId:s.id,name:value});dlg.close();refreshPresentation(result.session);}finally{saveButton.disabled=false;}}),'primary');
  const dlg=modal('重命名对话',field('对话名称',input),[btn('取消',()=>dlg.close()),saveButton]);input.focus();input.select();input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();saveButton.click();}};
}
async function setPinned(s){const result=await command({type:'session.pin',sessionId:s.id,pinned:!s.pinned});refreshPresentation(result.session);}
async function deleteSession(s){
  if(!await confirmAction('删除对话？',`删除「${name(s)}」的完整聊天历史并停止相关任务。已提交报告、报告证据、路线、学习状态及已派生的侧聊保留。报告仍在审查中时无法删除。`,'删除对话','danger'))return;
  await command({type:'session.delete',sessionId:s.id,confirm:true});removeLocal(s.courseId,s.id);await refreshCatalog();notice('对话已删除，报告和学习结果保留。');
}
async function renameTeaching(c){
  const input=el('input',{value:c.title,maxlength:100,'aria-label':'教学名称'});
  const saveButton=btn('保存',act(async()=>{const value=input.value.trim();if(!value)throw new Error('教学名称不能为空。');saveButton.disabled=true;try{const result=await command({type:'teaching.rename',courseId:c.id,title:value});dlg.close();courses.set(c.id,result.course);for(const [id,pane] of panes){if(pane.root.isConnected)pane.root.remove();panes.delete(id);}renderAll(true);save();}finally{saveButton.disabled=false;}}),'primary');
  const dlg=modal('重命名教学',field('教学名称',input),[btn('取消',()=>dlg.close()),saveButton]);input.focus();input.select();input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();saveButton.click();}};
}
function removeLocal(courseId,sessionId){
  const ids=new Set(sessionId?[sessionId]:[...sessions.values()].filter(s=>s.courseId===courseId).map(s=>s.id));
  for(const id of ids){cancelLiveRender(id);sessions.delete(id);histories.delete(id);partials.delete(id);panes.delete(id);delete ui.drafts[id];delete ui.sent?.[id];delete ui.sources[id];}
  for(const [id,task] of tasks)if(ids.has(task.sessionId)||(!sessionId&&task.courseId===courseId))tasks.delete(id);
  ui.tabs=ui.tabs.filter(t=>!ids.has(t.sessionId)&&(sessionId||t.courseId!==courseId));
  ui.side=ui.side.filter(t=>!ids.has(t.sessionId)&&(sessionId||t.courseId!==courseId));
  if(!ui.side.some(t=>t.id===ui.sideActive))ui.sideActive=ui.side.at(-1)?.id??null;
  if(!sessionId){courses.delete(courseId);courseRoutes.delete(courseId);reports.delete(courseId);if(ui.course===courseId)ui.course=null;}
  repairTabs();renderAll(false);save();
}
async function deleteSide(s){if(!await confirmAction('永久删除侧聊？',`「${courses.get(s.courseId)?.title??'教学'}」中的该侧聊及其历史会被删除。来源会话不受影响。`,'永久删除','danger'))return;await command({type:'side.delete',sessionId:s.id,confirm:true});removeLocal(s.courseId,s.id);notice('侧聊已删除');}
async function createTeaching(){
  if(!connected){showConnect();return;}
  const path=el('input',{placeholder:'例如 D:\\学习资料','aria-label':'工作区绝对路径'}),title=el('input',{placeholder:'例如 Python 循环入门','aria-label':'教学名称'}),folders=el('div',{class:'folder-list'});let chosen='';
  async function browse(target,allowPrompt=false){
    try{
      const data=await query({type:'workspace.browse',...(target?{path:target}:{})});
      if(!dlg.open)return;
      chosen=data.path;path.value=chosen;
      folders.replaceChildren(...[data.parent?btn('返回上级',act(()=>browse(data.parent))):null,...data.directories.map(d=>el('button',{type:'button',class:'folder-item',onclick:act(()=>browse(d.path))},icon('files',16),d.name))].filter(Boolean));
    }catch(error){
      if(allowPrompt&&error.code==='NOT_FOUND'&&target){
        const create=await confirmAction('未查到目录',`未查到该目录，是否在 ${target} 新建文件夹？`,'新建文件夹');
        if(!create||!dlg.open)return;
        const created=await command({type:'workspace.create',path:target});
        notice(`已新建文件夹：${created.path}`);
        await browse(created.path,false);
        return;
      }
      throw error;
    }
  }
  const choose=btn('选择文件夹',act(async()=>{
    choose.disabled=true;choose.textContent='等待选择…';
    try{const selected=await selectWorkspaceFolder(path.value.trim());if(!dlg.open||!selected.path)return;await browse(selected.path);}
    finally{choose.disabled=false;choose.textContent='选择文件夹';}
  }));
  const submit=btn('创建并进入主教学',act(async()=>{
    const cleanTitle=title.value.trim(),cleanPath=path.value.trim();
    if(!cleanTitle||!cleanPath)throw new Error('请填写教学名称并选择文件夹。');
    submit.disabled=true;
    try{
      let created;
      try{
        created=await command({type:'teaching.create',title:cleanTitle,workspace:cleanPath});
      }catch(error){
        if(error.code==='NOT_FOUND'){
          const ok=await confirmAction('未查到目录',`未查到该目录，是否在 ${cleanPath} 新建文件夹？`,'新建并创建教学');
          if(!ok||!dlg.open)return;
          created=await command({type:'teaching.create',title:cleanTitle,workspace:cleanPath,createDirectory:true});
        }else throw error;
      }
      dlg.close();await refreshCatalog();openSession(created.session);
    }finally{submit.disabled=false;}
  }),'primary');
  const dlg=modal('新建教学',el('div',{class:'form-stack'},el('p',{class:'muted'},'绑定一个本地资料目录。创建后在主教学对话中说明你的目标。'),field('工作区',el('div',{class:'inline-field workspace-field'},path,choose,btn('浏览路径',act(()=>browse(path.value.trim(),true))))),folders,field('教学名称',title)),[btn('取消',()=>dlg.close()),submit]);
  const workspace=courses.get(ui.course)?.workspace;if(workspace)await browse(workspace).catch(error=>notice(error.message,true));else folders.append(el('p',{class:'muted small'},'点击「选择文件夹」打开系统窗口，也可输入路径后点击「浏览路径」。'));
}
function normalizeSideTabs(){
  let active=ui.sideActive;
  const mainIds=new Set((ui.tabs??[]).map(t=>t.id));
  ui.side=(ui.side??[]).map(item=>{
    if(typeof item==='string'){const id=`side:${item}`;if(active===item)active=id;return {id,type:'session',sessionId:item};}
    if(item&&typeof item==='object'&&item.id&&mainIds.has(item.id)){const nid=`side-${crypto.randomUUID()}`;if(active===item.id)active=nid;return {...item,id:nid};}
    return item;
  }).filter(t=>t&&typeof t==='object'&&t.id);
  ui.sideActive=ui.side.some(t=>t.id===active)?active:(ui.side.at(-1)?.id??null);
}
function repairTabs(){
  // Deduplicate any collided tab IDs first (e.g. legacy 'slot-0' moved across queues)
  const seen=new Set();
  for(const t of ui.tabs){if(seen.has(t.id))t.id=`slot-${crypto.randomUUID()}`;seen.add(t.id);}
  if(!ui.tabs.some(t=>t.type==='session'))ui.tabs.unshift({id:`slot-${crypto.randomUUID()}`,type:'session',sessionId:null});
  if(!ui.tabs.some(t=>t.id===ui.slot&&t.type==='session'))ui.slot=ui.tabs.find(t=>t.type==='session').id;
  if(!ui.tabs.some(t=>t.id===ui.active))ui.active=ui.slot;
}
function selectTab(id){const tab=ui.tabs.find(t=>t.id===id);if(!tab)return;ui.active=id;if(tab.type==='session'){ui.slot=id;const s=sessions.get(tab.sessionId);if(s){ui.course=s.courseId;void loadConversation(s.id).catch(e=>notice(e.message,true));}}else if(tab.courseId)ui.course=tab.courseId;renderAll(false);save();}
function selectSideTab(id){
  const tab=ui.side.find(t=>t.id===id);if(!tab)return;
  if(!(narrow.matches?ui.narrowSide:ui.sideOpen))ui.sideMode='normal';
  ui.sideActive=id;ui.sideOpen=true;ui.narrowSide=true;if(narrow.matches)ui.narrowLeft=false;
  if(tab.type==='session'){const s=sessions.get(tab.sessionId);if(s){if(s.nodeId)ui.sources[`node:${s.courseId}:${s.nodeId}`]=true;void loadConversation(s.id).catch(e=>notice(e.message,true));}}
  renderAll(false);save();
}
function openSession(s){
  sessions.set(s.id,s);
  const inSide=ui.side.find(t=>t.type==='session'&&t.sessionId===s.id);if(inSide){selectSideTab(inSide.id);return;}
  repairTabs();let tab=ui.tabs.find(t=>t.sessionId===s.id);if(!tab){tab=ui.tabs.find(t=>t.id===ui.slot);tab.sessionId=s.id;}selectTab(tab.id);
}
function openRoute(courseId,target){
  const id=`route:${courseId}:${target}`;
  if(ui.side.some(t=>t.id===id)){renderedIds.side=null;selectSideTab(id);return;}
  if(!ui.tabs.some(t=>t.id===id))ui.tabs.push({id,type:'route',courseId,target});selectTab(id);
}
function openKnownSet(courseId=null,mode='course',previewTarget=null){
  const id='knownset:main';
  const sideHit=ui.side.find(t=>t.id===id);
  if(sideHit){if(courseId)sideHit.courseId=courseId;if(mode)sideHit.mode=mode;sideHit.previewTarget=previewTarget;renderedIds.side=null;selectSideTab(id);return;}
  let tab=ui.tabs.find(t=>t.id===id);if(!tab){tab={id,type:'knownset',courseId:courseId||ui.course||null,mode,previewTarget};ui.tabs.push(tab);}else{if(courseId)tab.courseId=courseId;if(mode)tab.mode=mode;tab.previewTarget=previewTarget;}renderedIds.main=null;selectTab(id);
}
function openSide(s){
  sessions.set(s.id,s);
  const inMain=ui.tabs.find(t=>t.type==='session'&&t.sessionId===s.id);if(inMain){selectTab(inMain.id);return;}
  let tab=ui.side.find(t=>t.type==='session'&&t.sessionId===s.id);
  if(!tab){tab={id:`side:${s.id}`,type:'session',sessionId:s.id};ui.side.push(tab);}
  selectSideTab(tab.id);
}
function closeSide(id){ui.side=ui.side.filter(t=>t.id!==id);if(ui.sideActive===id)ui.sideActive=ui.side.at(-1)?.id??null;renderedIds.side=null;renderAll(false);save();}
function closeTab(id){ui.tabs=ui.tabs.filter(t=>t.id!==id);repairTabs();selectTab(ui.active);}
const tabTitle=t=>t.type==='session'?(t.sessionId?name(sessions.get(t.sessionId)):'新会话'):t.type==='knownset'?'概念图谱':t.type==='file'?t.path.split(/[\\/]/).at(-1):t.target==='formal'?'正式路线':t.target==='proposal'?'修订提案':'路线草案';
const tabGlyph=t=>t.type==='session'?(sessions.get(t.sessionId)?.role==='side'?'branch':'chat'):t.type==='route'?'graph':t.type==='knownset'?'knownset':'file';
let suppressTabClick=false;
function captureTabRects(){
  const map=new Map();
  for(const n of topTabs.querySelectorAll('.tab'))map.set(n,n.getBoundingClientRect().left);
  return map;
}
function playTabFlip(before,skipNode){
  for(const [n,oldLeft] of before){
    if(n===skipNode||!n.isConnected)continue;
    const dx=oldLeft-n.getBoundingClientRect().left;
    if(Math.abs(dx)<0.5)continue;
    n.style.transition='none';n.style.transform=`translateX(${dx}px)`;
    n.getBoundingClientRect();
    n.style.transition='transform .18s var(--ease-out)';n.style.transform='';
    const clean=()=>{n.style.transition='';n.removeEventListener('transitionend',clean);};
    n.addEventListener('transitionend',clean);
  }
}
function startTabPointerDrag(e,node,dragSpec){
  if(e.button!==0||e.target.closest('.tab-close'))return;
  const startX=e.clientX,startY=e.clientY,origQueue=dragSpec.queue;
  let active=false,ghost=null,curQueue=origQueue,offsetX=0,fixedTop=0;
  const move=ev=>{
    if(!active){
      if(Math.hypot(ev.clientX-startX,ev.clientY-startY)<5)return;
      active=true;suppressTabClick=true;
      const rect=node.getBoundingClientRect();offsetX=startX-rect.left;fixedTop=rect.top;
      ghost=node.cloneNode(true);ghost.className=`tab tab-ghost ${curQueue==='side'?'in-side':'in-main'}`;
      ghost.style.width=`${rect.width}px`;ghost.style.height=`${rect.height}px`;
      ghost.style.left=`${rect.left}px`;ghost.style.top=`${fixedTop}px`;
      document.body.append(ghost);document.body.classList.add('tab-dragging');
      topTabs.classList.add('dragging-tab');node.classList.add('tab-placeholder');
    }
    ghost.style.left=`${ev.clientX-offsetX}px`;
    const mainRect=tabsEl.getBoundingClientRect(),sideRect=sideTabsEl.getBoundingClientRect();
    const sideHasSpace=sideRect.width>0;
    let targetQueue=curQueue;
    if(sideHasSpace&&ev.clientX>=sideRect.left-8)targetQueue='side';
    else if(ev.clientX<=mainRect.right+8)targetQueue='main';
    const targetStrip=targetQueue==='side'?sideTabsEl:tabsEl;
    tabsEl.classList.toggle('drop-target',targetQueue==='main'&&origQueue==='side');
    sideTabsEl.classList.toggle('drop-target',targetQueue==='side'&&origQueue==='main'&&sideTabsEl.classList.contains('empty-queue'));
    ghost.classList.toggle('in-side',targetQueue==='side');
    ghost.classList.toggle('in-main',targetQueue==='main');
    const siblings=[...targetStrip.querySelectorAll('.tab')].filter(n=>n!==node);
    const addBtn=targetStrip.querySelector('.tab-add');
    const hint=targetStrip.querySelector('.side-drop-hint');
    let insertBeforeNode=addBtn??null;
    for(const sib of siblings){
      const r=sib.getBoundingClientRect();
      if(ev.clientX<r.left+r.width/2){insertBeforeNode=sib;break;}
    }
    const alreadyInPlace=node.parentElement===targetStrip&&node.nextElementSibling===insertBeforeNode;
    if(!alreadyInPlace){
      const before=captureTabRects();
      if(hint)hint.hidden=true;
      targetStrip.insertBefore(node,insertBeforeNode);
      curQueue=targetQueue;
      playTabFlip(before,node);
    }
  };
  const end=()=>{
    window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',end);window.removeEventListener('pointercancel',end);
    if(!active)return;
    const finalStrip=curQueue==='side'?sideTabsEl:tabsEl;
    const finalIndex=[...finalStrip.querySelectorAll('.tab')].indexOf(node);
    ghost?.remove();document.body.classList.remove('tab-dragging');
    topTabs.classList.remove('dragging-tab');tabsEl.classList.remove('drop-target');sideTabsEl.classList.remove('drop-target');
    node.classList.remove('tab-placeholder');
    setTimeout(()=>{suppressTabClick=false;},0);
    if(curQueue===origQueue){
      const list=origQueue==='main'?ui.tabs:ui.side;
      const fromIdx=list.findIndex(t=>t.id===dragSpec.id);
      if(fromIdx>=0&&finalIndex>=0&&fromIdx!==finalIndex){
        const [item]=list.splice(fromIdx,1);list.splice(finalIndex,0,item);
        renderTabs();renderSideTabs();save();
      }else{renderTabs();renderSideTabs();}
    }else{
      const src=origQueue==='main'?ui.tabs:ui.side,dst=curQueue==='main'?ui.tabs:ui.side;
      const fromIdx=src.findIndex(t=>t.id===dragSpec.id);
      if(fromIdx>=0){
        const [item]=src.splice(fromIdx,1);
        const at=Math.max(0,Math.min(dst.length,finalIndex<0?dst.length:finalIndex));
        dst.splice(at,0,item);
        if(origQueue==='main')repairTabs();
        else{
          if(ui.sideActive===dragSpec.id)ui.sideActive=ui.side.at(-1)?.id??null;
          if(item.type==='session'&&item.sessionId)ui.tabs=ui.tabs.filter(t=>t===item||!(t.type==='session'&&!t.sessionId));
          repairTabs();
        }
        renderedIds.main=null;renderedIds.side=null;
        if(curQueue==='side')selectSideTab(item.id);
        else selectTab(item.id);
      }
    }
  };
  window.addEventListener('pointermove',move);window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
}
function tabItem(label,glyph,active,select,close,dragSpec=null){
  const node=el('div',{class:`tab${active?' selected':''}`},el('button',{type:'button',class:'tab-label',role:'tab','aria-selected':active?'true':'false',onclick:()=>{if(!suppressTabClick)select();},title:label},icon(glyph,14),el('span',{},label)),ib('close',`关闭标签：${label}`,close,{class:'icon-button tab-close'}));
  if(dragSpec)node.addEventListener('pointerdown',e=>startTabPointerDrag(e,node,dragSpec));
  return node;
}
function renderTabs(){
  tabsEl.replaceChildren(
    ...ui.tabs.map(t=>tabItem(tabTitle(t),tabGlyph(t),t.id===ui.active,()=>selectTab(t.id),()=>closeTab(t.id),{queue:'main',id:t.id})),
    ib('plus','新增会话标签槽',()=>{const id=`slot-${crypto.randomUUID()}`;ui.tabs.push({id,type:'session',sessionId:null});selectTab(id);},{class:'icon-button tab-add'})
  );
}
function renderSideTabs(){
  const items=ui.side.map(t=>tabItem(tabTitle(t),tabGlyph(t),t.id===ui.sideActive,()=>selectSideTab(t.id),()=>closeSide(t.id),{queue:'side',id:t.id})).filter(Boolean);
  sideTabsEl.classList.toggle('empty-queue',!items.length);
  sideTabsEl.hidden=false;
  sideTabsEl.replaceChildren(...(items.length?items:[el('span',{class:'side-drop-hint'},'拖至右侧分屏')]));
}
function emptyState(title,description,actions=[]){return el('div',{class:'empty-state'},el('div',{class:'empty-mark'},icon('logo',62)),el('p',{class:'eyebrow'},'Knowgent'),el('h1',{},title),el('p',{},description),el('div',{class:'empty-actions'},actions));}
function renderAll(force=false){renderRail();renderLeft();renderTabs();renderSideTabs();renderMain(force);renderSide(force);renderShell();}
function renderPane(container,tab,slot,force=false){
  const identity=tab?`${tab.id}:${tab.sessionId??''}:${tab.mode??''}:${tab.previewTarget??''}:${tab.courseId??''}`:'__empty__';
  if(!force&&renderedIds[slot]===identity)return;renderedIds[slot]=identity;paneCleanups[slot]?.();paneCleanups[slot]=null;container.replaceChildren();
  if(tab?.type==='route'){paneCleanups[slot]=routeView(container,tab,{name:courses.get(tab.courseId)?.title,openSession,startTeacher,refresh:async()=>{await refreshCatalog();for(const s of sessions.values())if(s.courseId===tab.courseId&&s.role==='main'&&histories.has(s.id))void loadConversation(s.id).catch(()=>{});},confirm:confirmAction});return;}
  if(tab?.type==='knownset'){paneCleanups[slot]=knownSetView(container,tab,{currentCourseId:ui.course,getCourses:()=>[...courses.values()].reverse()});return;}
  if(tab?.type==='file'){paneCleanups[slot]=renderPreview(container,tab);return;}
  const s=sessions.get(tab?.sessionId);
  if(s){container.append(conversation(s,s.role==='side'));const p=panes.get(s.id);p?.restoreScroll?.();p?.repositionFloat?.();return;}
  if(slot==='side'){container.append(el('div',{class:'side-empty'},icon('branch',26),el('p',{},'将任意标签拖到顶栏右侧分屏显示，或从会话新建侧聊。')));return;}
  container.append(emptyState(connected?'开始一段新的学习':'连接本地教学工作台',connected?'新建教学，或从左侧打开已保存的会话。每项教学的路线、进度和侧聊都独立保留。':'使用启动终端显示的本进程令牌，连接本机教学服务。',[btn(connected?'新建教学':'连接后端',act(connected?createTeaching:showConnect),'primary')]));
}
function renderMain(force=false){renderPane(body,activeTab(),'main',force);}
function renderSide(force=false){renderSideTabs();renderPane(right,sideTab(),'side',force);}
const PERMISSION_MODES=[
  {id:'strict',label:'仅工作区',icon:'lock',desc:'仅允许读取已明确附加或授权的文件，最严格隔离。'},
  {id:'auto',label:'自动',icon:'shield',desc:'课程工作区与附件直接可读；外部路径需确认。'},
  {id:'turbo',label:'完全开放',icon:'shieldAlert',desc:'无打扰读取本机教学资料（始终屏蔽密钥与内部库）。'},
];
const currentPermissionMode=()=>settings?.permissionMode??'auto';
function syncPermissionButtons(){
  const mode=PERMISSION_MODES.find(m=>m.id===currentPermissionMode())??PERMISSION_MODES[1];
  for(const pane of panes.values()){
    if(!pane.permBtn)continue;
    pane.permBtn.replaceChildren(icon(mode.icon,14),el('span',{},mode.label),icon('down',12));
    pane.permBtn.title=`文件读取权限：${mode.label}（${mode.desc}）`;
  }
}
let dismissPermMenu;
function openPermissionMenu(anchor){
  dismissPermMenu?.();
  const active=currentPermissionMode();
  const menu=el('div',{class:'perm-menu',role:'menu','aria-label':'文件读取权限模式'});
  for(const item of PERMISSION_MODES){
    const row=el('button',{type:'button',role:'menuitemradio','aria-checked':String(item.id===active),class:'perm-item',onclick:act(async()=>{
      close();
      if(item.id===currentPermissionMode())return;
      if(connected&&settings){
        settings=await command({type:'settings.update',expectedRevision:settings.revision,patch:{permissionMode:item.id}});
        syncPermissionButtons();
        notice(`文件权限已切换为「${item.label}」`);
      }
    })},
      el('span',{class:'perm-item-icon'},icon(item.icon,16)),
      el('div',{class:'perm-item-copy'},el('strong',{},item.label),el('span',{},item.desc)),
      item.id===active?el('span',{class:'perm-item-check'},icon('check',15)):null
    );
    menu.append(row);
  }
  document.body.append(menu);
  const rect=anchor.getBoundingClientRect();
  const left=Math.max(8,Math.min(rect.right-menu.offsetWidth,innerWidth-menu.offsetWidth-8));
  const top=Math.max(8,rect.top-menu.offsetHeight-8);
  menu.style.left=`${left}px`;menu.style.top=`${top}px`;
  function close(){menu.remove();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',onKey,true);dismissPermMenu=undefined;}
  function outside(e){if(!menu.contains(e.target)&&!anchor.contains(e.target))close();}
  function onKey(e){if(e.key==='Escape')close();}
  document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',onKey,true);dismissPermMenu=close;
}
function fileToBase64(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>{const res=String(reader.result??'');resolve(res.slice(res.indexOf(',')+1));};
    reader.onerror=()=>reject(new Error(`无法读取文件：${file.name}`));
    reader.readAsDataURL(file);
  });
}
const thumbUrls=new Map();
function fileGlyph(name){
  const ext=String(name||'').match(/\.([a-zA-Z0-9]{1,5})$/)?.[1]?.toLowerCase()??'';
  if(ext==='json')return '{}';
  if(ext==='md'||ext==='markdown')return 'M↓';
  if(ext==='pdf')return 'PDF';
  if(['xlsx','xls','csv'].includes(ext))return '⊞';
  if(['docx','doc'].includes(ext))return 'W';
  if(['pptx','ppt'].includes(ext))return 'P';
  if(['ts','tsx','js','jsx','mjs','py','c','cpp','h','java','rs','go','sql','html','css','sh','ps1'].includes(ext))return '</>';
  return ext?ext.toUpperCase():'FILE';
}
function createInlineFileToken(path,displayName){
  const label=displayName||path.split(/[\\/]/).at(-1)||path;
  const span=el('span',{class:'inline-file-token',contenteditable:'false','data-path':path,'data-name':label,title:path},
    el('span',{class:'inline-file-glyph'},fileGlyph(label)),
    el('span',{class:'inline-file-label'},label)
  );
  return span;
}
function conversation(s,side=false){
  const current=panes.get(s.id);if(current&&current.side===side)return current.root;
  const c=courses.get(s.courseId),messages=el('div',{class:'messages',role:'log','aria-label':'消息记录'}),transcript=el('div',{class:'transcript'},messages),compose=el('div',{class:'compose'}),queue=el('div',{class:'queue'}),attachmentRow=el('div',{class:'attachments'});
  const info=el('div',{class:'chat-heading'},el('div',{class:'chat-avatar'},icon(side?'branch':s.role==='main'?'chat':'file',20)),el('div',{class:'chat-heading-text'},el('h2',{},side?'侧边聊天':name(s)),el('p',{},side?`${c?.title??'教学'} · 来源：${(s.sourceDeleted?`${s.sourceDisplayName??'来源会话'} · 已删除`:name(sessions.get(s.sourceSessionId)))}`:`${c?.title??'教学'} · ${s.role==='teacher'?`路线 v${s.routeVersion}`:roleText[s.role]}`)));
  const reportAction=s.role==='teacher'?btn('结束并提交报告',act(()=>finish(s))):null;
  const openSideAction=act(async()=>openSide((await command({type:'session.open-side',sourceSessionId:s.id})).session));
  const openRouteAction=()=>openRoute(s.courseId,'formal');
  let chatHead,paneRef;
  const headerFold=createHeaderFold('chat',collapsed=>{
    for(const p of panes.values())p.applyHeaderCollapsed?.(collapsed);
  });
  const tools=el('div',{class:'tool-row'},!side&&ib('branch','从当前会话新建侧聊',openSideAction),reportAction,!side&&ib('graph','查看正式路线',openRouteAction),headerFold.collapseBtn());
  const refreshHeaderFold=()=>{
    headerFold.refresh(()=>[
      !side?{icon:'branch',label:'从当前会话新建侧聊',onclick:openSideAction}:null,
      reportAction?{icon:'finish',label:reportAction.textContent||'结束并提交报告',disabled:reportAction.disabled,onclick:act(()=>finish(s))}:null,
      !side?{icon:'graph',label:'查看正式路线',onclick:openRouteAction}:null,
    ]);
  };
  refreshHeaderFold();
  const draft=ui.drafts[s.id]??={text:'',files:[],images:[]};
  if(!Array.isArray(draft.images))draft.images=[];
  const defaultPlaceholder='和Knowgent一起学习，@可提及，/可执行操作';
  const input=el('div',{class:'compose-editor',contenteditable:'true',role:'textbox','aria-multiline':'true','aria-label':side?'侧聊消息':'教学消息','data-placeholder':defaultPlaceholder});
  let editorDisabled=false,savedRange=null;
  const rememberRange=()=>{
    const sel=window.getSelection();
    if(sel&&sel.rangeCount&&input.contains(sel.anchorNode))savedRange=sel.getRangeAt(0).cloneRange();
  };
  const restoreOrEndRange=()=>{
    const sel=window.getSelection();if(!sel)return null;
    if(savedRange&&input.contains(savedRange.startContainer)){sel.removeAllRanges();sel.addRange(savedRange);return savedRange;}
    const r=document.createRange();r.selectNodeContents(input);r.collapse(false);sel.removeAllRanges();sel.addRange(r);return r;
  };
  const serializeEditor=()=>{
    let text='';const inlineFiles=[];
    const walk=node=>{
      if(node.nodeType===Node.TEXT_NODE){text+=node.textContent??'';return;}
      if(node.nodeType!==Node.ELEMENT_NODE)return;
      if(node.classList.contains('inline-file-token')){
        const p=node.getAttribute('data-path'),n=node.getAttribute('data-name')||p;
        if(p&&!inlineFiles.includes(p))inlineFiles.push(p);
        text+=`@${n}`;return;
      }
      if(node.tagName==='BR'){text+='\n';return;}
      if(node.tagName==='DIV'&&text&&!text.endsWith('\n'))text+='\n';
      for(const child of node.childNodes)walk(child);
    };
    for(const child of input.childNodes)walk(child);
    const allFiles=[...new Set([...inlineFiles,...draft.images.map(img=>img.path)])];
    return {text:text.replace(/\u200B/g,''),files:allFiles};
  };
  const syncDraft=()=>{
    const parts=[];
    const walk=node=>{
      if(node.nodeType===Node.TEXT_NODE){if(node.textContent)parts.push({t:'txt',v:node.textContent});return;}
      if(node.nodeType!==Node.ELEMENT_NODE)return;
      if(node.classList.contains('inline-file-token')){parts.push({t:'file',path:node.getAttribute('data-path'),name:node.getAttribute('data-name')});return;}
      if(node.tagName==='BR'){parts.push({t:'txt',v:'\n'});return;}
      if(node.tagName==='DIV'&&parts.length)parts.push({t:'txt',v:'\n'});
      for(const child of node.childNodes)walk(child);
    };
    for(const child of input.childNodes)walk(child);
    draft.parts=parts;draft.text=serializeEditor().text;save();
  };
  if(Array.isArray(draft.parts)&&draft.parts.length){
    for(const p of draft.parts){
      if(p.t==='file'&&p.path)input.append(createInlineFileToken(p.path,p.name));
      else if(p.t==='txt'&&p.v)input.append(document.createTextNode(p.v));
    }
  }else if(draft.text){input.textContent=draft.text;}
  const insertFileToken=(path,displayName,replaceRange=null)=>{
    if(editorDisabled)return;
    const totalCount=serializeEditor().files.length;
    if(totalCount>=10){notice('每条消息最多附加 10 个文件。',true);return;}
    input.focus();
    const sel=window.getSelection();
    const range=replaceRange??restoreOrEndRange();
    if(!range||!sel)return;
    range.deleteContents();
    const token=createInlineFileToken(path,displayName);
    const space=document.createTextNode(' ');
    range.insertNode(space);
    range.insertNode(token);
    const after=document.createRange();
    after.setStartAfter(space);after.collapse(true);
    sel.removeAllRanges();sel.addRange(after);
    savedRange=after.cloneRange();
    syncDraft();
  };
  let mentionMenu=null,mentionItems=[],mentionIndex=0,mentionRange=null;
  const closeMention=()=>{mentionMenu?.remove();mentionMenu=null;mentionItems=[];mentionIndex=0;mentionRange=null;};
  const SLASH_COMMANDS=[{name:'compact',icon:'compact',desc:'压缩当前对话历史，释放上下文窗口空间（可附带保留重点）'}];
  let slashMenu=null,slashItems=[],slashIndex=0;
  const closeSlash=()=>{slashMenu?.remove();slashMenu=null;slashItems=[];slashIndex=0;};
  function updateSlash(){
    if(input.querySelector('.inline-file-token')){closeSlash();return;}
    const raw=input.textContent??'';
    const match=raw.match(/^\/([a-z0-9-]*)$/i);
    if(!match){closeSlash();return;}
    const q=match[1].toLowerCase();
    const matched=SLASH_COMMANDS.filter(c=>c.name.startsWith(q));
    if(!matched.length){closeSlash();return;}
    closeMention();
    slashItems=matched;slashIndex=0;
    if(!slashMenu){slashMenu=el('div',{class:'slash-menu',role:'listbox','aria-label':'斜杠命令'});compose.style.position='relative';compose.append(slashMenu);}
    renderSlash();
  }
  function renderSlash(){
    if(!slashMenu)return;
    slashMenu.replaceChildren(...slashItems.map((item,idx)=>el('button',{type:'button',role:'option',class:`slash-item${idx===slashIndex?' active':''}`,onmousedown:e=>{e.preventDefault();pickSlash(item.name);}},icon(item.icon,15),el('strong',{},`/${item.name}`),el('span',{},item.desc))));
  }
  function pickSlash(cmdName){
    closeSlash();
    input.textContent=`/${cmdName}`;
    const r=document.createRange();r.selectNodeContents(input);r.collapse(false);
    const sel=window.getSelection();sel?.removeAllRanges();sel?.addRange(r);
    syncDraft();
    if(cmdName==='compact'&&!submit.disabled)void runCompact('');
  }
  async function runCompact(instructions=''){
    if(editorDisabled||submit.dataset.sending==='true')return;
    closeSlash();closeMention();
    submit.dataset.sending='true';submit.disabled=true;
    notice('正在压缩上下文…');
    try{
      const res=await command({type:'session.compact',sessionId:s.id,...(instructions.trim()?{instructions:instructions.trim()}:{})});
      input.replaceChildren();draft.text='';draft.parts=[];save();
      const hist=histories.get(s.id);
      if(hist&&res.contextUsage){hist.contextUsage=res.contextUsage;updateContextRing(res.contextUsage);}
      notice(`已压缩上下文：${formatTokens(res.tokensBefore)} → ${formatTokens(res.tokensAfter)} tokens`);
      await loadConversation(s.id);
    }catch(error){
      notice(error.message||'上下文压缩失败。',true);
    }finally{
      delete submit.dataset.sending;submit.disabled=editorDisabled;
    }
  }
  async function updateMention(){
    const sel=window.getSelection();
    if(!sel||!sel.rangeCount||!sel.isCollapsed||!courses.get(s.courseId)?.workspace){closeMention();return;}
    const node=sel.anchorNode,offset=sel.anchorOffset;
    if(!node||node.nodeType!==Node.TEXT_NODE||!input.contains(node)){closeMention();return;}
    const before=(node.textContent??'').slice(0,offset);
    const match=before.match(/(?:^|\s)@([^\s@]{0,40})$/);
    if(!match){closeMention();return;}
    const start=offset-match[1].length-1;
    const r=document.createRange();r.setStart(node,start);r.setEnd(node,offset);mentionRange=r;
    const filter=match[1].toLowerCase();
    try{
      const entries=await query({type:'file.tree',courseId:s.courseId,path:'.'});
      const files=entries.filter(e=>!e.directory&&(!filter||e.name.toLowerCase().includes(filter))).slice(0,12);
      if(!files.length){closeMention();return;}
      mentionItems=files;mentionIndex=0;
      if(!mentionMenu){mentionMenu=el('div',{class:'mention-menu',role:'listbox','aria-label':'工作区文件'});compose.style.position='relative';compose.append(mentionMenu);}
      renderMention();
    }catch{closeMention();}
  }
  function renderMention(){
    if(!mentionMenu)return;
    mentionMenu.replaceChildren(...mentionItems.map((item,idx)=>el('button',{type:'button',role:'option',class:`mention-item${idx===mentionIndex?' active':''}`,onmousedown:e=>{e.preventDefault();pickMention(item.name);}},el('span',{class:'inline-file-glyph'},fileGlyph(item.name)),el('span',{},item.name))));
  }
  function pickMention(filename){
    const r=mentionRange;closeMention();
    insertFileToken(filename,filename,r);
  }
  input.oninput=()=>{
    if(!input.textContent&&!input.querySelector('.inline-file-token'))input.replaceChildren();
    rememberRange();syncDraft();updateSlash();if(!slashMenu)void updateMention();
  };
  input.onkeyup=rememberRange;input.onmouseup=rememberRange;
  input.onblur=()=>setTimeout(()=>{closeMention();closeSlash();},140);
  const send=act(async()=>{
    if(editorDisabled)return;
    closeMention();closeSlash();
    const {text,files:paths}=serializeEditor();
    const cleanText=text.trim();
    if(!cleanText&&!paths.length)return;
    const compactMatch=!paths.length&&cleanText.match(/^\/compact(?:\s+([\s\S]*))?$/i);
    if(compactMatch){await runCompact(compactMatch[1]??'');return;}
    const payload=paths.length?{type:'message.attach',sessionId:s.id,text:cleanText||'请读取并讨论这些资料。',files:paths}:{type:'message.send',sessionId:s.id,text:cleanText};
    const signature=JSON.stringify(payload);const requestId=draft.pending?.signature===signature?draft.pending.id:crypto.randomUUID();draft.pending={signature,id:requestId};save();
    submit.dataset.sending='true';submit.disabled=true;try{const task=await command({...payload,requestId});rememberTask(task);const now=serializeEditor();if(now.text.trim()===cleanText&&JSON.stringify(now.files)===JSON.stringify(payload.files??[])){input.replaceChildren();draft.text='';draft.parts=[];draft.images=[];draft.files=[];delete draft.pending;}touch(s);save();attachments();if(ui.nav==='chat')renderLeft();updateConversation(s.id);}finally{delete submit.dataset.sending;submit.disabled=editorDisabled;}
  });
  const submit=ib('up','发送消息',send,{class:'icon-button send-button'});
  input.onkeydown=e=>{
    if(slashMenu&&slashItems.length){
      if(e.key==='ArrowDown'){e.preventDefault();slashIndex=(slashIndex+1)%slashItems.length;renderSlash();return;}
      if(e.key==='ArrowUp'){e.preventDefault();slashIndex=(slashIndex+slashItems.length-1)%slashItems.length;renderSlash();return;}
      if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();pickSlash(slashItems[slashIndex].name);return;}
      if(e.key==='Escape'){e.preventDefault();closeSlash();return;}
    }
    if(mentionMenu&&mentionItems.length){
      if(e.key==='ArrowDown'){e.preventDefault();mentionIndex=(mentionIndex+1)%mentionItems.length;renderMention();return;}
      if(e.key==='ArrowUp'){e.preventDefault();mentionIndex=(mentionIndex+mentionItems.length-1)%mentionItems.length;renderMention();return;}
      if(e.key==='Enter'||e.key==='Tab'){e.preventDefault();pickMention(mentionItems[mentionIndex].name);return;}
      if(e.key==='Escape'){e.preventDefault();closeMention();return;}
    }
    if(e.key==='Backspace'){
      const sel=window.getSelection();
      if(sel&&sel.rangeCount&&sel.isCollapsed){
        const {anchorNode,anchorOffset}=sel;
        let prev=null;
        if(anchorNode===input&&anchorOffset>0)prev=input.childNodes[anchorOffset-1];
        else if(anchorNode.nodeType===Node.TEXT_NODE&&anchorOffset===0)prev=anchorNode.previousSibling;
        if(prev&&prev.nodeType===Node.ELEMENT_NODE&&prev.classList.contains('inline-file-token')){
          e.preventDefault();prev.remove();if(!input.textContent&&!input.querySelector('.inline-file-token'))input.replaceChildren();syncDraft();return;
        }
      }
    }
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!submit.disabled)void send();}
  };
  function addImage(entry){
    if(draft.images.some(img=>img.path===entry.path))return;
    if(serializeEditor().files.length>=10){notice('每条消息最多附加 10 个文件。',true);return;}
    draft.images.push({path:entry.path,name:entry.name});save();attachments();
  }
  const uploadFiles=act(async fileList=>{
    const list=[...fileList];if(!list.length)return;
    if(serializeEditor().files.length+list.length>10){notice('每条消息最多附加 10 个文件。',true);return;}
    const payload=[],localFiles=[];
    for(const f of list){
      if(f.size>20*1024*1024){notice(`文件过大（超过 20MB）：${f.name}`,true);continue;}
      const b64=await fileToBase64(f);
      const mime=f.type||'application/octet-stream';
      const fname=f.name||`pasted-${Date.now()}.${mime.split('/')[1]||'png'}`;
      payload.push({name:fname,mime,base64:b64});
      localFiles.push({file:f,mime});
    }
    if(!payload.length)return;
    const {files:saved}=await uploadAttachments(s.id,payload);
    for(const [idx,item] of saved.entries()){
      if(item.isImage){
        const blobUrl=URL.createObjectURL(localFiles[idx].file);
        thumbUrls.set(item.path,blobUrl);
        addImage(item);
      }else{
        insertFileToken(item.path,item.name);
      }
    }
  });
  function loadThumbIfMissing(imgItem,imgEl){
    if(thumbUrls.has(imgItem.path)){imgEl.src=thumbUrls.get(imgItem.path);return;}
    void query({type:'file.preview',courseId:s.courseId,path:imgItem.path}).then(res=>{
      const url=URL.createObjectURL(new Blob([bytes(res.base64)],{type:res.mime}));
      thumbUrls.set(imgItem.path,url);
      if(imgEl.isConnected)imgEl.src=url;
    }).catch(()=>{});
  }
  function attachments(){
    attachmentRow.replaceChildren(...draft.images.map(item=>{
      const remove=()=>{draft.images=draft.images.filter(i=>i.path!==item.path);save();attachments();};
      const imgEl=el('img',{alt:item.name});
      loadThumbIfMissing(item,imgEl);
      return el('div',{class:'attach-thumb',title:item.name,onclick:e=>{
        if(e.target.closest('button'))return;
        const src=thumbUrls.get(item.path);if(!src)return;
        modal(item.name,el('div',{class:'attach-lightbox'},el('img',{src,alt:item.name})),[btn('关闭',()=>document.querySelector('#dialog')?.close())]);
      }},imgEl,el('button',{type:'button',class:'attach-thumb-close',title:`移除 ${item.name}`,'aria-label':`移除 ${item.name}`,onclick:remove},icon('close',11)));
    }));
    attachmentRow.hidden=!draft.images.length;
  }
  const filePicker=el('input',{type:'file',multiple:true,hidden:true,onchange:()=>{if(filePicker.files?.length){void uploadFiles(filePicker.files);filePicker.value='';}}});
  const add=ib('clip','上传本地文件（或直接拖拽/粘贴图片）',()=>filePicker.click());
  const mode=PERMISSION_MODES.find(m=>m.id===currentPermissionMode())??PERMISSION_MODES[1];
  const permBtn=el('button',{type:'button',class:'perm-trigger','aria-haspopup':'menu',title:`文件读取权限：${mode.label}（${mode.desc}）`,onclick:()=>openPermissionMenu(permBtn)},icon(mode.icon,14),el('span',{},mode.label),icon('down',12));
  const ctxRingSvg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  ctxRingSvg.setAttribute('viewBox','0 0 20 20');ctxRingSvg.setAttribute('width','18');ctxRingSvg.setAttribute('height','18');ctxRingSvg.setAttribute('aria-hidden','true');
  const ctxTrack=document.createElementNS('http://www.w3.org/2000/svg','circle');
  for(const [k,v] of Object.entries({cx:'10',cy:'10',r:'7.2',fill:'none',stroke:'currentColor','stroke-width':'2.2',opacity:'0.22'}))ctxTrack.setAttribute(k,v);
  const ctxCircumference=2*Math.PI*7.2;
  const ctxArc=document.createElementNS('http://www.w3.org/2000/svg','circle');
  for(const [k,v] of Object.entries({cx:'10',cy:'10',r:'7.2',fill:'none',stroke:'currentColor','stroke-width':'2.2','stroke-linecap':'round',transform:'rotate(-90 10 10)','stroke-dasharray':String(ctxCircumference),'stroke-dashoffset':String(ctxCircumference)}))ctxArc.setAttribute(k,v);
  ctxRingSvg.append(ctxTrack,ctxArc);
  let latestContextUsage=null,ctxPopover=null;
  const closeCtxPopover=()=>{ctxPopover?.remove();ctxPopover=null;document.removeEventListener('pointerdown',outsideCtx,true);document.removeEventListener('keydown',escCtx,true);};
  const outsideCtx=e=>{if(ctxPopover&&!ctxPopover.contains(e.target)&&!ctxBtn.contains(e.target))closeCtxPopover();};
  const escCtx=e=>{if(e.key==='Escape')closeCtxPopover();};
  function formatTokens(n){
    if(!Number.isFinite(n)||n<=0)return '0';
    if(n<1000)return String(Math.round(n));
    const k=n/1000;
    return `${k>=100?Math.round(k):k.toFixed(1).replace(/\.0$/,'')}K`;
  }
  function updateContextRing(usage){
    latestContextUsage=usage??null;
    const pct=Math.max(0,Math.min(100,usage?.percent??0));
    ctxArc.setAttribute('stroke-dashoffset',String(ctxCircumference*(1-pct/100)));
    ctxBtn.classList.toggle('warn',pct>=75&&pct<90);
    ctxBtn.classList.toggle('danger',pct>=90);
    ctxBtn.title=usage?`上下文窗口：已用 ${Math.round(pct)}%（${formatTokens(usage.totalUsed)} / ${formatTokens(usage.contextWindow)} tokens）`:'上下文窗口用量';
  }
  function openContextPopover(){
    if(ctxPopover){closeCtxPopover();return;}
    const u=latestContextUsage??{contextWindow:128000,totalUsed:0,instructionsAndTools:0,conversation:0,free:128000,percent:0};
    const instPct=u.contextWindow>0?Math.min(100,(u.instructionsAndTools/u.contextWindow)*100):0;
    const convPct=u.contextWindow>0?Math.min(100-instPct,(u.conversation/u.contextWindow)*100):0;
    const pctLabel=Math.round(u.percent);
    const bar=el('div',{class:'ctx-bar'},
      el('span',{class:'ctx-bar-inst',style:`width:${instPct.toFixed(2)}%`}),
      el('span',{class:'ctx-bar-conv',style:`width:${convPct.toFixed(2)}%`})
    );
    const compactBtn=el('button',{type:'button',class:'ctx-compact-btn',disabled:editorDisabled||submit.dataset.sending==='true',onclick:()=>{closeCtxPopover();void runCompact('');}},icon('compact',13),el('span',{},'压缩上下文 (/compact)'));
    ctxPopover=el('div',{class:'ctx-popover',role:'dialog','aria-label':'Context Window'},
      el('div',{class:'ctx-title'},'Context Window'),
      el('div',{class:'ctx-summary'},el('strong',{},`${pctLabel}% used`),el('span',{class:'muted'},`${formatTokens(u.totalUsed)} of ${formatTokens(u.contextWindow)} tokens`)),
      bar,
      el('div',{class:'ctx-rows'},
        el('div',{class:'ctx-row'},el('span',{class:'ctx-row-label'},el('i',{class:'ctx-dot inst'}),'Instructions and tools'),el('span',{class:'ctx-row-val'},formatTokens(u.instructionsAndTools))),
        el('div',{class:'ctx-row'},el('span',{class:'ctx-row-label'},el('i',{class:'ctx-dot conv'}),'Conversation'),el('span',{class:'ctx-row-val'},formatTokens(u.conversation))),
        el('div',{class:'ctx-row'},el('span',{class:'ctx-row-label'},el('i',{class:'ctx-dot free'}),'Free'),el('span',{class:'ctx-row-val'},formatTokens(u.free)))
      ),
      el('div',{class:'ctx-foot'},compactBtn)
    );
    document.body.append(ctxPopover);
    const rect=ctxBtn.getBoundingClientRect();
    const w=ctxPopover.offsetWidth||276,h=ctxPopover.offsetHeight||210;
    ctxPopover.style.left=`${Math.max(8,Math.min(rect.right-w,innerWidth-w-8))}px`;
    ctxPopover.style.top=`${Math.max(8,rect.top-h-8)}px`;
    document.addEventListener('pointerdown',outsideCtx,true);
    document.addEventListener('keydown',escCtx,true);
  }
  const ctxBtn=el('button',{type:'button',class:'icon-button ctx-ring-btn',title:'上下文窗口用量','aria-label':'查看上下文窗口用量',onclick:openContextPopover},ctxRingSvg);
  const stop=ib('stop','停止当前回复并暂停队列',act(async()=>{await command({type:'run.stop',sessionId:s.id});await refreshTasks();}),{class:'icon-button stop-button'});
  compose.append(filePicker,attachmentRow,input,el('div',{class:'compose-toolbar'},el('div',{class:'tool-row'},add),el('div',{class:'tool-row'},permBtn,ctxBtn,stop,submit)));
  input.onpaste=e=>{
    const items=[...(e.clipboardData?.items??[])].filter(it=>it.kind==='file'&&it.type.startsWith('image/'));
    if(items.length){
      e.preventDefault();
      const files=items.map(it=>it.getAsFile()).filter(Boolean);
      if(files.length)void uploadFiles(files);
      return;
    }
    const plain=e.clipboardData?.getData('text/plain');
    if(plain!==undefined){
      e.preventDefault();
      const sel=window.getSelection();
      if(sel&&sel.rangeCount){const r=sel.getRangeAt(0);r.deleteContents();const tn=document.createTextNode(plain);r.insertNode(tn);r.setStartAfter(tn);r.collapse(true);sel.removeAllRanges();sel.addRange(r);rememberRange();syncDraft();}
    }
  };
  const dropOverlay=el('div',{class:'drop-overlay','aria-hidden':'true'},icon('clip',26),el('span',{},'松开以添加到当前对话'));
  const conceptBar=el('div',{class:'chat-concepts',hidden:true});
  chatHead=el('header',{class:'chat-head'},info,tools);
  chatHead.hidden=headerFold.isCollapsed();
  const turnRail=el('nav',{class:'turn-rail',hidden:true,'aria-label':'本对话轮次导航'});
  const transcriptStage=el('div',{class:'transcript-stage'},turnRail,transcript);
  const exerciseDock=el('div',{class:'exercise-dock',hidden:true,'aria-label':'交互题卡'});
  const root=el('section',{class:'conversation','aria-label':side?'侧聊会话':'正式会话'},chatHead,conceptBar,headerFold.dock,transcriptStage,el('div',{class:'compose-area'},exerciseDock,queue,compose),dropOverlay);
  let turnPreview=null;
  const hideTurnPreview=()=>{turnPreview?.remove();turnPreview=null;};
  const plainPreview=(raw,max=140)=>String(raw??'').replace(/```[\s\S]*?```/g,' [代码] ').replace(/[#>*_`~\[\]()]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
  const formatClock=iso=>{if(!iso)return '';const d=new Date(iso);return Number.isNaN(d.getTime())?'':`${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;};
  let turnEntries=[],scrollRaf=0;
  function updateRailFade(){
    if(turnRail.hidden)return;
    const overflow=turnRail.scrollHeight>turnRail.clientHeight+4;
    turnRail.classList.toggle('fade-top',overflow&&turnRail.scrollTop>4);
    turnRail.classList.toggle('fade-bottom',overflow&&turnRail.scrollHeight-turnRail.scrollTop-turnRail.clientHeight>4);
  }
  turnRail.addEventListener('scroll',updateRailFade,{passive:true});
  turnRail.addEventListener('wheel',e=>{
    if(turnRail.scrollHeight<=turnRail.clientHeight+4)return;
    e.preventDefault();e.stopPropagation();
    turnRail.scrollTop+=e.deltaY;
    updateRailFade();
  },{passive:false});
  function syncTurnHighlight(){
    if(!turnEntries.length||!transcript.isConnected||!transcript.clientHeight)return;
    const baseTop=transcript.getBoundingClientRect().top+Math.min(140,transcript.clientHeight*0.28);
    let activeIdx=0;
    for(let i=0;i<turnEntries.length;i++){
      const target=turnEntries[i].el;
      if(!target?.isConnected)continue;
      if(target.getBoundingClientRect().top<=baseTop)activeIdx=i;
      else break;
    }
    if(transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<24)activeIdx=turnEntries.length-1;
    turnEntries.forEach((entry,idx)=>{
      const active=idx===activeIdx;
      entry.dot.classList.toggle('active',active);
      entry.dot.setAttribute('aria-current',active?'true':'false');
      if(active&&turnRail.scrollHeight>turnRail.clientHeight+8){
        const top=entry.dot.offsetTop-turnRail.clientHeight/2+entry.dot.offsetHeight/2;
        turnRail.scrollTo({top:Math.max(0,top),behavior:'auto'});
      }
    });
    updateRailFade();
  }
  function updateTurnRail(turns){
    const railSig=turns.map(t=>`${t.prompt?.slice(0,64)??''}\u0001${t.reply?.slice(0,140)??''}\u0001${t.createdAt??''}`).join('\u0000');
    if(railSig===paneRef.lastRailSig&&turns.length===turnEntries.length&&turnEntries.every((entry,i)=>entry.el===turns[i]?.el))return;
    paneRef.lastRailSig=railSig;
    hideTurnPreview();
    turnEntries=[];
    if(turns.length<2){turnRail.hidden=true;turnRail.replaceChildren();return;}
    turnRail.hidden=false;
    const total=turns.length;
    turnRail.replaceChildren(...turns.map((turn,idx)=>{
      const title=plainPreview(turn.prompt,64)||`第 ${idx+1} 轮`;
      const snippet=plainPreview(turn.reply,140)||'（暂无回复正文）';
      const clock=formatClock(turn.createdAt);
      const dot=el('button',{type:'button',class:'turn-dot','aria-label':`跳转到第 ${idx+1} 轮：${title}`,onmouseenter:()=>{
        hideTurnPreview();
        turnPreview=el('div',{class:'turn-preview',role:'tooltip'},
          el('div',{class:'turn-preview-title'},title),
          el('div',{class:'turn-preview-snippet'},snippet),
          el('div',{class:'turn-preview-foot'},el('span',{},`${idx+1} of ${total}`),clock?el('span',{},clock):null)
        );
        document.body.append(turnPreview);
        const r=dot.getBoundingClientRect();
        const ph=turnPreview.offsetHeight||100,pw=turnPreview.offsetWidth||280;
        const left=Math.min(r.right+12,innerWidth-pw-12);
        const top=Math.max(10,Math.min(r.top-12,innerHeight-ph-10));
        turnPreview.style.left=`${Math.max(8,left)}px`;
        turnPreview.style.top=`${top}px`;
      },onmouseleave:hideTurnPreview,onblur:hideTurnPreview,onclick:()=>{
        hideTurnPreview();
        if(turn.el?.isConnected){
          turn.el.scrollIntoView({behavior:'smooth',block:'start'});
        }
      }},el('i',{class:'turn-dot-mark','aria-hidden':'true'}));
      turnEntries.push({dot,el:turn.el});
      return dot;
    }));
    requestAnimationFrame(syncTurnHighlight);
  }
  const paneState={savedScrollTop:0,wasAtEnd:true};
  transcript.addEventListener('scroll',()=>{
    if(!transcript.isConnected||!transcript.clientHeight)return;
    paneState.savedScrollTop=transcript.scrollTop;
    paneState.wasAtEnd=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<100;
    if(!scrollRaf)scrollRaf=requestAnimationFrame(()=>{scrollRaf=0;syncTurnHighlight();});
  },{passive:true});
  const restoreScroll=()=>{
    hideTurnPreview();
    requestAnimationFrame(()=>{
      if(!transcript.isConnected)return;
      transcript.scrollTop=paneState.wasAtEnd?transcript.scrollHeight:paneState.savedScrollTop;
      syncTurnHighlight();
    });
  };
  let dragDepth=0;
  const hasFiles=e=>[...(e.dataTransfer?.types??[])].some(t=>t==='Files'||t==='application/x-teacher-file');
  root.ondragenter=e=>{if(!hasFiles(e))return;e.preventDefault();dragDepth++;root.classList.add('drag-over');};
  root.ondragover=e=>{if(!hasFiles(e))return;e.preventDefault();};
  root.ondragleave=e=>{if(!hasFiles(e))return;dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)root.classList.remove('drag-over');};
  root.ondrop=e=>{
    if(!hasFiles(e))return;e.preventDefault();dragDepth=0;root.classList.remove('drag-over');
    const path=e.dataTransfer.getData('application/x-teacher-file');
    if(path){
      try{
        const item=JSON.parse(path);
        if(item.courseId!==s.courseId)throw new Error('请使用当前教学的工作区文件。');
        const fname=item.path.split(/[\\/]/).at(-1);
        if(/\.(png|jpe?g|webp|gif)$/i.test(fname))addImage({path:item.path,name:fname});
        else insertFileToken(item.path,fname);
      }catch(error){notice(error.message,true);}
    }else if(e.dataTransfer.files?.length){void uploadFiles(e.dataTransfer.files);}
  };
  const setDisabled=(flag,placeholder)=>{
    editorDisabled=Boolean(flag);
    input.contentEditable=editorDisabled?'false':'true';
    input.classList.toggle('disabled',editorDisabled);
    input.setAttribute('data-placeholder',placeholder||defaultPlaceholder);
  };
  const applyHeaderCollapsed=collapsed=>{
    headerFold.sync(collapsed);
    chatHead.hidden=collapsed;
    conceptBar.hidden=collapsed||!paneRef.hasConcepts;
    requestAnimationFrame(()=>{if(transcript.isConnected)syncTurnHighlight();});
  };
  paneRef={root,side,chatHead,conceptBar,hasConcepts:false,headerFold,refreshHeaderFold,applyHeaderCollapsed,messages,transcript,exerciseDock,queue,input,setDisabled,submit,stop,compose,reportAction,permBtn,updateContextRing,updateTurnRail,syncTurnHighlight,restoreScroll,paneState,msgCache:new Map(),liveArticle:null,lastLiveAt:0,lastDockSig:null,lastRailSig:null,repositionFloat:()=>applyExerciseFloatBox(paneRef)};
  panes.set(s.id,paneRef);attachments();updateConversation(s.id,true);return root;
}
function rememberTask(task){if(!task?.id)return;const previous=tasks.get(task.id);if(!previous||task.revision>=previous.revision)tasks.set(task.id,task);}
function messageCopyBar(text,role){
  if(!text||!text.trim())return null;
  let timer;
  const copyBtn=el('button',{type:'button',class:'icon-button msg-copy-btn',title:'复制整条消息','aria-label':'复制整条消息',onclick:act(async()=>{
    await navigator.clipboard.writeText(text);
    copyBtn.replaceChildren(icon('check',14));
    copyBtn.classList.add('copied');
    notice('已复制消息');
    clearTimeout(timer);
    timer=setTimeout(()=>{copyBtn.replaceChildren(icon('copy',14));copyBtn.classList.remove('copied');},1500);
  })},icon('copy',14));
  return el('div',{class:`message-actions ${role}`},copyBtn);
}
const exerciseKindText={single_choice:'单选题',multi_choice:'多选题',fill_blank:'填空题'};
const exerciseStatusText={pending:'待作答',submitted:'已作答',skipped:'已跳过'};
const exerciseFloatKey='knowgent-exercise-float-v1';
function readExerciseFloat(){
  const saved=read(exerciseFloatKey,null);
  return {
    floating:Boolean(saved?.floating),
    x:Number.isFinite(saved?.x)?saved.x:null,
    y:Number.isFinite(saved?.y)?saved.y:null,
    width:Number.isFinite(saved?.width)?saved.width:null,
    height:Number.isFinite(saved?.height)?saved.height:null,
  };
}
let exerciseFloat=readExerciseFloat();
function saveExerciseFloat(){store(exerciseFloatKey,exerciseFloat);}
function computeExerciseFloatRect(pane,collapsed){
  const vw=window.innerWidth,vh=window.innerHeight;
  const minW=340,maxW=Math.max(minW,Math.min(760,vw-24));
  const paneRect=pane?.root?.isConnected?pane.root.getBoundingClientRect():{left:0,right:vw,top:44,width:vw,height:vh-44};
  const rightGap=paneRect.right-(paneRect.left+paneRect.width/2+340);
  const autoW=Math.round(Math.max(360,Math.min(440,rightGap>340?rightGap-24:400,maxW)));
  const width=Math.round(Math.max(minW,Math.min(maxW,exerciseFloat.width??autoW)));
  const minH=220,maxH=Math.max(minH,vh-68);
  const height=!collapsed&&exerciseFloat.height!=null?Math.round(Math.max(minH,Math.min(maxH,exerciseFloat.height))):null;
  const estH=collapsed?44:(height??Math.min(460,Math.round(vh*0.62)));
  const defaultX=Math.round(paneRect.right-width-18);
  const defaultY=Math.round(Math.max(paneRect.top+60,56));
  const x=Math.round(Math.max(8,Math.min(vw-width-8,exerciseFloat.x??defaultX)));
  const y=Math.round(Math.max(48,Math.min(vh-Math.min(estH,120)-8,exerciseFloat.y??defaultY)));
  return {x,y,width,height,minW,maxW,minH,maxH};
}
function applyExerciseFloatBox(pane){
  const dock=pane?.exerciseDock;
  if(!dock||dock.hidden)return;
  const floating=Boolean(exerciseFloat.floating);
  const collapsed=Boolean(dock.querySelector('.exercise-dock-bar'));
  dock.classList.toggle('is-floating',floating);
  const card=dock.querySelector('.exercise-card');
  if(!floating){
    dock.style.left='';dock.style.top='';dock.style.width='';
    if(card){card.style.height='';card.classList.remove('has-custom-height');}
    return;
  }
  const rect=computeExerciseFloatRect(pane,collapsed);
  dock.style.left=`${rect.x}px`;
  dock.style.top=`${rect.y}px`;
  dock.style.width=`${rect.width}px`;
  if(card){
    if(rect.height!=null){card.style.height=`${rect.height}px`;card.classList.add('has-custom-height');}
    else{card.style.height='';card.classList.remove('has-custom-height');}
  }
}
window.addEventListener('resize',()=>{
  for(const p of panes.values())if(p.root?.isConnected)applyExerciseFloatBox(p);
});
function bindExerciseDrag(handle,dock,pane,onAfterDrag){
  if(!handle)return;
  handle.addEventListener('pointerdown',e=>{
    if(!exerciseFloat.floating||e.button!==0)return;
    if(e.target.closest('button,input,textarea,select,a,.exercise-nav,.exercise-dots'))return;
    const startX=e.clientX,startY=e.clientY;
    const startRect=dock.getBoundingClientRect();
    let moved=false;
    const move=ev=>{
      const dx=ev.clientX-startX,dy=ev.clientY-startY;
      if(!moved&&Math.hypot(dx,dy)<4)return;
      if(!moved){
        moved=true;
        dock.classList.add('is-dragging');
        document.body.classList.add('tab-dragging');
      }
      const vw=window.innerWidth,vh=window.innerHeight;
      const w=dock.offsetWidth||startRect.width;
      const nx=Math.round(Math.max(8,Math.min(vw-w-8,startRect.left+dx)));
      const ny=Math.round(Math.max(48,Math.min(vh-52,startRect.top+dy)));
      dock.style.left=`${nx}px`;
      dock.style.top=`${ny}px`;
    };
    const end=()=>{
      window.removeEventListener('pointermove',move);
      window.removeEventListener('pointerup',end);
      window.removeEventListener('pointercancel',end);
      if(!moved)return;
      dock.classList.remove('is-dragging');
      document.body.classList.remove('tab-dragging');
      const r=dock.getBoundingClientRect();
      exerciseFloat.x=Math.round(r.left);
      exerciseFloat.y=Math.round(r.top);
      saveExerciseFloat();
      onAfterDrag?.();
    };
    window.addEventListener('pointermove',move);
    window.addEventListener('pointerup',end);
    window.addEventListener('pointercancel',end);
  });
}
function attachExerciseResizeHandles(card,dock,pane){
  const dirs=['w','e','s','sw','se'];
  for(const dir of dirs){
    const h=el('div',{class:`exercise-resize-handle dir-${dir}`,'aria-hidden':'true',title:dir==='se'||dir==='sw'?'拖拽调整大小（双击还原自适应高度）':'拖拽调整大小'});
    if(dir==='se'||dir==='sw'){
      h.addEventListener('dblclick',e=>{
        e.stopPropagation();
        exerciseFloat.height=null;
        saveExerciseFloat();
        applyExerciseFloatBox(pane);
      });
    }
    h.addEventListener('pointerdown',e=>{
      if(!exerciseFloat.floating||e.button!==0)return;
      e.preventDefault();e.stopPropagation();
      const startX=e.clientX,startY=e.clientY;
      const startRect=dock.getBoundingClientRect();
      const cardRect=card.getBoundingClientRect();
      const vw=window.innerWidth,vh=window.innerHeight;
      const minW=340,maxW=Math.max(minW,Math.min(760,vw-24));
      const minH=220,maxH=Math.max(minH,vh-68);
      dock.classList.add('is-resizing');
      document.body.classList.add('tab-dragging');
      const move=ev=>{
        const dx=ev.clientX-startX,dy=ev.clientY-startY;
        let nextLeft=startRect.left,nextW=startRect.width,nextH=cardRect.height;
        if(dir.includes('e')){
          nextW=Math.max(minW,Math.min(maxW,vw-startRect.left-8,startRect.width+dx));
        }
        if(dir.includes('w')){
          const maxGrow=startRect.right-8;
          nextW=Math.max(minW,Math.min(maxW,maxGrow,startRect.width-dx));
          nextLeft=startRect.right-nextW;
        }
        if(dir.includes('s')){
          nextH=Math.max(minH,Math.min(maxH,vh-startRect.top-8,cardRect.height+dy));
        }
        dock.style.left=`${Math.round(nextLeft)}px`;
        dock.style.width=`${Math.round(nextW)}px`;
        if(dir.includes('s')){
          card.style.height=`${Math.round(nextH)}px`;
          card.classList.add('has-custom-height');
        }
      };
      const end=()=>{
        window.removeEventListener('pointermove',move);
        window.removeEventListener('pointerup',end);
        window.removeEventListener('pointercancel',end);
        dock.classList.remove('is-resizing');
        document.body.classList.remove('tab-dragging');
        const r=dock.getBoundingClientRect();
        exerciseFloat.x=Math.round(r.left);
        exerciseFloat.y=Math.round(r.top);
        exerciseFloat.width=Math.round(r.width);
        if(dir.includes('s'))exerciseFloat.height=Math.round(card.getBoundingClientRect().height);
        saveExerciseFloat();
      };
      window.addEventListener('pointermove',move);
      window.addEventListener('pointerup',end);
      window.addEventListener('pointercancel',end);
    });
    card.append(h);
  }
}
function exerciseDraftFor(record){
  let d=exerciseDrafts.get(record.id);
  if(!d){d={selected:new Set(),blanks:{},rationale:'',skipOpen:false,skipNote:'',submitting:false};exerciseDrafts.set(record.id,d);}
  return d;
}
function dockStateFor(sessionId,list){
  let st=exerciseDockState.get(sessionId);
  if(!st){
    const pending=list.filter(x=>x.status==='pending').at(-1);
    st={activeId:pending?.id??list.at(-1)?.id??null,collapsed:!pending,seenIds:new Set(list.map(x=>x.id))};
    exerciseDockState.set(sessionId,st);
    return st;
  }
  const newlyAdded=list.filter(x=>!st.seenIds.has(x.id));
  for(const item of newlyAdded)st.seenIds.add(item.id);
  if(newlyAdded.length){
    const latest=newlyAdded.at(-1);
    st.activeId=latest.id;
    if(latest.status==='pending')st.collapsed=false;
  }
  if(!list.some(x=>x.id===st.activeId)){
    const pending=list.filter(x=>x.status==='pending').at(-1);
    st.activeId=pending?.id??list.at(-1)?.id??null;
  }
  return st;
}
function upsertLocalExercise(sessionId,record){
  const h=histories.get(sessionId);
  if(!h||!record?.id)return false;
  const list=Array.isArray(h.exercises)?[...h.exercises]:[];
  const idx=list.findIndex(item=>item.id===record.id);
  if(idx>=0)list[idx]=record;else list.push(record);
  list.sort((a,b)=>(Date.parse(a.createdAt??'')||0)-(Date.parse(b.createdAt??'')||0));
  h.exercises=list;
  return true;
}
function exercisePromptSummary(prompt){
  return String(prompt??'').replace(/(?<!\\)\\n(?![a-z]{2})/g,' ').replace(/```[\s\S]*?```/g,' [代码] ').replace(/\$\$[\s\S]*?\$\$/g,' [公式] ').replace(/\$[^$\n]+\$/g,m=>m.slice(1,-1)).replace(/[#>*_`~]/g,' ').replace(/\s+/g,' ').trim().slice(0,60);
}
function locateExerciseMessage(pane,runId){
  if(!pane?.messages||!runId)return false;
  const target=pane.messages.querySelector(`.message.assistant[data-run-id="${CSS.escape(runId)}"]`);
  if(!target)return false;
  target.scrollIntoView({behavior:'smooth',block:'center'});
  target.classList.remove('msg-locate-flash');
  void target.offsetWidth;
  target.classList.add('msg-locate-flash');
  setTimeout(()=>target.classList.remove('msg-locate-flash'),1400);
  return true;
}
function renderExerciseDock(pane,s,list,locked){
  const dock=pane.exerciseDock;if(!dock)return;
  if(!list.length){dock.hidden=true;dock.replaceChildren();return;}
  dock.hidden=false;
  const activeEl=document.activeElement;
  const focusedField=activeEl&&dock.contains(activeEl)?activeEl.getAttribute?.('data-exercise-field'):null;
  const focusSel=focusedField&&'selectionStart' in activeEl?{start:activeEl.selectionStart,end:activeEl.selectionEnd}:null;
  const st=dockStateFor(s.id,list);
  const currentIdx=Math.max(0,list.findIndex(x=>x.id===st.activeId));
  const record=list[currentIdx]??list[0];
  st.activeId=record.id;
  const total=list.length;
  const syncTranscriptAfterDock=()=>{
    requestAnimationFrame(()=>{
      if(!pane.transcript.isConnected)return;
      if(pane.paneState?.wasAtEnd)pane.transcript.scrollTop=pane.transcript.scrollHeight;
      pane.syncTurnHighlight?.();
    });
  };
  const go=delta=>{
    const nextIdx=(currentIdx+delta+total)%total;
    st.activeId=list[nextIdx].id;
    renderExerciseDock(pane,s,list,locked);
    syncTranscriptAfterDock();
  };
  const jumpTo=idx=>{
    st.activeId=list[idx].id;
    renderExerciseDock(pane,s,list,locked);
    syncTranscriptAfterDock();
  };
  const toggleCollapse=()=>{
    st.collapsed=!st.collapsed;
    renderExerciseDock(pane,s,list,locked);
    syncTranscriptAfterDock();
  };
  const canLocate=Boolean(record.runId&&pane.messages.querySelector(`.message.assistant[data-run-id="${CSS.escape(record.runId)}"]`));
  const floating=Boolean(exerciseFloat.floating);
  const floatBtn=el('button',{
    type:'button',
    class:`exercise-head-btn icon-only${floating?' active':''}`,
    title:floating?'停靠回输入框上方':'弹出为浮动窗口（可拖拽、可调大小、置顶）',
    'aria-label':floating?'停靠回输入框上方':'弹出为浮动窗口',
    onclick:e=>{
      e.stopPropagation();
      exerciseFloat.floating=!exerciseFloat.floating;
      saveExerciseFloat();
      renderExerciseDock(pane,s,list,locked);
      syncTranscriptAfterDock();
      for(const [pid] of panes)if(pid!==s.id&&histories.get(pid)?.exercises?.length)updateConversation(pid);
    }
  },icon(floating?'dockIn':'popout',14));
  const locateBtn=canLocate?el('button',{type:'button',class:'exercise-head-btn icon-only',title:'定位该题对应的老师讲解','aria-label':'定位该题对应的老师讲解',onclick:e=>{e.stopPropagation();locateExerciseMessage(pane,record.runId);}},icon('focus',14)):null;
  const navControls=total>1?el('div',{class:'exercise-nav'},
    el('button',{type:'button',class:'exercise-nav-btn prev',title:'上一题','aria-label':'上一题',onclick:e=>{e.stopPropagation();go(-1);}},icon('right',13)),
    el('span',{class:'exercise-counter'},`${currentIdx+1} / ${total}`),
    el('button',{type:'button',class:'exercise-nav-btn',title:'下一题','aria-label':'下一题',onclick:e=>{e.stopPropagation();go(1);}},icon('right',13))
  ):el('span',{class:'exercise-counter solo'},`1 / 1`);

  if(st.collapsed){
    const summaryText=exercisePromptSummary(record.exercise.prompt);
    let suppressBarClick=false;
    const bar=el('div',{class:`exercise-dock-bar ${record.status}`,onclick:()=>{if(!suppressBarClick)toggleCollapse();}},
      navControls,
      !floating?el('span',{class:'exercise-kind'},exerciseKindText[record.exercise.kind]??'交互题'):null,
      el('span',{class:'exercise-bar-summary'},summaryText),
      el('div',{class:'exercise-head-actions'},
        floatBtn,
        locateBtn,
        el('button',{type:'button',class:'exercise-head-btn icon-only expand',title:'展开题卡','aria-label':'展开题卡',onclick:e=>{e.stopPropagation();toggleCollapse();}},icon('down',14))
      )
    );
    dock.replaceChildren(bar);
    applyExerciseFloatBox(pane);
    bindExerciseDrag(bar,dock,pane,()=>{suppressBarClick=true;setTimeout(()=>{suppressBarClick=false;},0);});
    return;
  }

  const ex=record.exercise,pending=record.status==='pending',interactive=pending&&!locked;
  const draft=pending?exerciseDraftFor(record):null;
  const sub=record.submission;
  const dots=!floating&&total>1&&total<=12?el('div',{class:'exercise-dots',role:'tablist','aria-label':'切换题目'},...list.map((item,i)=>el('button',{
    type:'button',role:'tab','aria-selected':String(i===currentIdx),
    class:`exercise-dot ${item.status}${i===currentIdx?' active':''}`,
    title:`第 ${i+1} 题 · ${exerciseKindText[item.exercise.kind]??'交互题'}（${exerciseStatusText[item.status]??item.status}）`,
    onclick:()=>jumpTo(i)
  }))):null;
  const head=el('div',{class:'exercise-head'},
    el('div',{class:'exercise-head-left'},
      navControls,
      !floating?el('span',{class:'exercise-kind'},exerciseKindText[ex.kind]??'交互题'):null,
      dots
    ),
    el('div',{class:'exercise-head-actions'},
      floatBtn,
      locateBtn,
      el('button',{type:'button',class:'exercise-head-btn icon-only',title:'收起题卡','aria-label':'收起题卡',onclick:toggleCollapse},icon('down',14))
    )
  );
  const promptEl=el('div',{class:'exercise-prompt'},markdown(ex.prompt,{unescapeBreaks:true}));
  const body=el('div',{class:'exercise-body'});
  const canSubmit=()=>{
    if(!interactive||!draft||draft.submitting)return false;
    if(ex.kind==='fill_blank')return (ex.blanks??[]).some(b=>(draft.blanks[b.id]??'').trim().length>0);
    return draft.selected.size>0;
  };
  let submitBtn=null,skipConfirmBtn=null;
  const syncActions=()=>{
    if(submitBtn){submitBtn.disabled=!canSubmit();submitBtn.textContent=draft?.submitting?'提交中…':'提交作答';}
    if(skipConfirmBtn){skipConfirmBtn.disabled=Boolean(draft?.submitting);skipConfirmBtn.textContent=draft?.submitting?'提交中…':'确认跳过';}
  };
  const doSubmit=async action=>{
    if(!interactive||!draft||draft.submitting)return;
    draft.submitting=true;syncActions();
    try{
      const payload={type:'exercise.submit',sessionId:s.id,exerciseId:record.id,action};
      if(action==='answer'){
        if(ex.kind==='fill_blank'){
          const blankAnswers={};
          for(const b of ex.blanks??[]){const v=(draft.blanks[b.id]??'').trim();if(v)blankAnswers[b.id]=v;}
          payload.blankAnswers=blankAnswers;
        }else{
          payload.selectedOptionIds=[...draft.selected];
        }
        if(draft.rationale.trim())payload.rationale=draft.rationale.trim();
      }else if(draft.skipNote.trim()){
        payload.note=draft.skipNote.trim();
      }
      const res=await command(payload);
      exerciseDrafts.delete(record.id);
      if(res?.exercise)upsertLocalExercise(s.id,res.exercise);
      const updatedList=Array.isArray(histories.get(s.id)?.exercises)?histories.get(s.id).exercises:[];
      const nextPending=updatedList.find(x=>x.status==='pending');
      if(nextPending){st.activeId=nextPending.id;st.collapsed=false;}
      else if(!exerciseFloat.floating){st.collapsed=true;}
      if(res?.task)rememberTask(res.task);
      if(pane.paneState)pane.paneState.wasAtEnd=true;
      updateConversation(s.id,true);
      await refreshTasks();
    }catch(error){
      draft.submitting=false;syncActions();
      notice(error.message||'提交失败，请重试。',true);
    }
  };

  if(ex.kind==='fill_blank'){
    const blanks=ex.blanks??[];
    const compactGrid=blanks.length>=2&&blanks.every(b=>b.label.length<=24);
    const grid=el('div',{class:`exercise-blanks${compactGrid?' two-col':''}`});
    const inputs=[];
    for(const [idx,b] of blanks.entries()){
      const val=pending?(draft.blanks[b.id]??''):(sub?.blankAnswers?.[b.id]??'');
      const labelEl=el('div',{class:'exercise-blank-label'},markdown(b.label,{unescapeBreaks:true}));
      if(interactive){
        const inp=el('input',{
          type:'text',class:'exercise-blank-input',value:val,
          'data-exercise-field':`${record.id}:blank:${b.id}`,
          'aria-label':b.label,
          oninput:e=>{draft.blanks[b.id]=e.target.value;syncActions();},
          onkeydown:e=>{
            if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(canSubmit())void doSubmit('answer');return;}
            if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
              e.preventDefault();
              if(inputs[idx+1])inputs[idx+1].focus();
              else if(rationaleInput)rationaleInput.focus();
            }
          }
        });
        inputs.push(inp);
        grid.append(el('div',{class:'exercise-blank-row'},labelEl,inp));
      }else{
        const answered=Boolean(val.trim());
        grid.append(el('div',{class:'exercise-blank-row readonly'},labelEl,el('div',{class:`exercise-blank-val${answered?'':' empty'}`},answered?val:'（未填）')));
      }
    }
    body.append(grid);
  }else{
    const opts=ex.options??[];
    const compactOpts=opts.length>=3&&opts.length<=4&&opts.every(o=>!o.text.includes('\n')&&!o.text.includes('```')&&o.text.length<=28);
    const listEl=el('div',{class:`exercise-options${compactOpts?' two-col':''}`,role:ex.kind==='single_choice'?'radiogroup':'group','aria-label':exerciseKindText[ex.kind]});
    const chosenSet=pending?draft.selected:new Set(sub?.selectedOptionIds??[]);
    const optionButtons=[];
    const refreshSelection=()=>{
      for(const {id,node} of optionButtons){
        const on=chosenSet.has(id);
        node.classList.toggle('selected',on);
        node.setAttribute('aria-checked',String(on));
      }
      syncActions();
    };
    for(const opt of opts){
      const on=chosenSet.has(opt.id);
      const marker=el('span',{class:`exercise-opt-key${ex.kind==='multi_choice'?' multi':''}`},opt.id);
      const text=el('div',{class:'exercise-opt-text'},markdown(opt.text,{unescapeBreaks:true}));
      if(interactive){
        const optBtn=el('button',{
          type:'button',class:`exercise-option${on?' selected':''}`,
          role:ex.kind==='single_choice'?'radio':'checkbox',
          'aria-checked':String(on),
          onclick:()=>{
            if(draft.submitting)return;
            if(ex.kind==='single_choice'){chosenSet.clear();chosenSet.add(opt.id);}
            else if(chosenSet.has(opt.id))chosenSet.delete(opt.id);
            else chosenSet.add(opt.id);
            refreshSelection();
          }
        },marker,text);
        optionButtons.push({id:opt.id,node:optBtn});
        listEl.append(optBtn);
      }else{
        listEl.append(el('div',{class:`exercise-option readonly${on?' selected':' muted-opt'}`},marker,text));
      }
    }
    body.append(listEl);
  }

  let rationaleInput=null;
  if(interactive&&(ex.allowRationale||ex.kind==='fill_blank')){
    rationaleInput=el('input',{
      type:'text',class:'exercise-rationale-input',
      value:draft.rationale,
      placeholder:ex.kind==='fill_blank'?'补充思路或说明（可选）':'一句话说明理由（可选）',
      'data-exercise-field':`${record.id}:rationale`,
      'aria-label':'补充理由（可选）',
      oninput:e=>{draft.rationale=e.target.value;},
      onkeydown:e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(canSubmit())void doSubmit('answer');}}
    });
    body.append(rationaleInput);
  }else if(!pending&&sub?.rationale){
    body.append(el('div',{class:'exercise-note-view'},el('span',{class:'exercise-note-tag'},'理由'),el('span',{},sub.rationale)));
  }else if(record.status==='skipped'){
    body.append(el('div',{class:'exercise-note-view skipped'},el('span',{class:'exercise-note-tag'},'已跳过'),el('span',{},sub?.note||'暂不作答，先听讲解')));
  }

  let foot=null;
  if(interactive){
    const skipBox=el('div',{class:'exercise-skip-box',hidden:!draft.skipOpen});
    const skipInput=el('input',{
      type:'text',class:'exercise-skip-input',
      value:draft.skipNote,
      placeholder:'说说卡在哪或想先听哪块（可选，直接确认跳过也可）',
      'data-exercise-field':`${record.id}:skip`,
      'aria-label':'跳过原因（可选）',
      oninput:e=>{draft.skipNote=e.target.value;},
      onkeydown:e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void doSubmit('skip');}}
    });
    skipConfirmBtn=el('button',{type:'button',class:'button subtle exercise-skip-confirm',onclick:()=>void doSubmit('skip')},'确认跳过');
    const skipCancelBtn=el('button',{type:'button',class:'button exercise-skip-cancel',onclick:()=>{draft.skipOpen=false;skipBox.hidden=true;}},'取消');
    skipBox.append(skipInput,el('div',{class:'exercise-skip-actions'},skipCancelBtn,skipConfirmBtn));

    const skipToggle=el('button',{type:'button',class:'exercise-skip-link',onclick:()=>{
      draft.skipOpen=!draft.skipOpen;
      skipBox.hidden=!draft.skipOpen;
      if(draft.skipOpen)skipInput.focus();
    }},'不会 / 跳过');
    submitBtn=el('button',{type:'button',class:'button primary exercise-submit-btn',onclick:()=>void doSubmit('answer')},'提交作答');
    syncActions();
    foot=el('div',{class:'exercise-foot-wrap'},skipBox,el('div',{class:'exercise-foot'},skipToggle,submitBtn));
  }

  const scrollArea=el('div',{class:'exercise-scroll'},promptEl,body);
  const card=el('section',{class:`exercise-card ${record.status}`,'data-exercise-id':record.id,'aria-label':`${exerciseKindText[ex.kind]??'交互题'} · ${exerciseStatusText[record.status]??record.status}`},head,scrollArea,foot);
  if(floating)attachExerciseResizeHandles(card,dock,pane);
  dock.replaceChildren(card);
  applyExerciseFloatBox(pane);
  bindExerciseDrag(head,dock,pane);
  if(focusedField){
    const restored=dock.querySelector(`[data-exercise-field="${CSS.escape(focusedField)}"]`);
    if(restored){restored.focus({preventScroll:true});if(focusSel&&typeof restored.setSelectionRange==='function'){try{restored.setSelectionRange(focusSel.start,focusSel.end);}catch{}}}
  }
}
function reconcileChildren(parent,desired){
  const want=new Set(desired);
  for(const child of [...parent.childNodes])if(!want.has(child))child.remove();
  let cursor=parent.firstChild;
  for(const node of desired){
    if(cursor===node){cursor=cursor.nextSibling;continue;}
    parent.insertBefore(node,cursor);
  }
}
function cancelLiveRender(id){
  const pending=liveRenderTimers.get(id);
  if(!pending)return;
  clearTimeout(pending.timer);
  if(pending.raf)cancelAnimationFrame(pending.raf);
  liveRenderTimers.delete(id);
}
function traceCacheKey(trace){
  if(!trace)return '';
  const s=trace.searched?.length?trace.searched.map(x=>x.url).join(','):'';
  const o=trace.opened?.length?trace.opened.map(x=>x.url).join(','):'';
  return `${trace.runId??''}|${trace.durationMs??''}|${trace.thinking?.length??0}|${s}|${o}`;
}
function syncLiveArticle(pane,s,partial){
  const runKey=String(partial.runId??'');
  const liveFresh=pane.liveRunId!==partial.runId;
  pane.liveRunId=partial.runId;
  let host=pane.liveArticle;
  if(!host||host.dataset.runKey!==runKey){
    const stateBadge=badge(partial.done?'同步中':'生成中','accent');
    const traceSlot=el('div',{class:'live-trace-slot',hidden:true});
    const bodySlot=el('div',{class:'live-body-slot'});
    const article=el('article',{class:`message assistant live${liveFresh?' msg-enter':''}`,...(partial.runId?{'data-run-id':partial.runId}:{})},
      el('div',{class:'message-label'},roleText[s.role],stateBadge),traceSlot,bodySlot);
    article.dataset.runKey=runKey;
    host={article,stateBadge,traceSlot,bodySlot,dataset:article.dataset,lastText:null,lastTraceKey:null};
    pane.liveArticle=host;
  }
  host.stateBadge.textContent=partial.done?'同步中':'生成中';
  const liveTraceKey=`${partial.done?1:0}|${partial.thinkingEndedAt?1:0}|${partial.thinking?.length??0}|${partial.activeTool?.name??''}|${partial.searched?.length??0}|${partial.opened?.length??0}`;
  if(host.lastTraceKey!==liveTraceKey){
    host.lastTraceKey=liveTraceKey;
    const liveTrace=messageTrace(partial.trace,partial);
    host.traceSlot.hidden=!liveTrace;
    host.traceSlot.replaceChildren(...(liveTrace?[liveTrace]:[]));
  }
  const hasTrace=!host.traceSlot.hidden;
  const textKey=partial.text?`T:${partial.text}`:(hasTrace?'E':'W');
  if(host.lastText!==textKey){
    host.lastText=textKey;
    const liveBody=partial.text?markdown(partial.text):(!hasTrace?el('div',{class:'thinking-row'},el('i',{class:'breathe-dot','aria-hidden':'true'}),el('span',{class:'shimmer-text'},'正在准备回复…')):null);
    host.bodySlot.replaceChildren(...(liveBody?[liveBody]:[]));
  }
  return host.article;
}
function renderLiveOnly(id){
  const pane=panes.get(id),s=sessions.get(id);if(!pane||!s)return;
  const history=histories.get(id),stored=history?.messages??[],partial=partials.get(id);
  if(!partial||stored.some(m=>m.runId===partial.runId&&m.role==='assistant')){updateConversation(id);return;}
  const atEnd=pane.transcript.isConnected&&pane.transcript.clientHeight>0
    ? (pane.transcript.scrollHeight-pane.transcript.scrollTop-pane.transcript.clientHeight<100)
    : (pane.paneState?.wasAtEnd??true);
  const liveArticle=syncLiveArticle(pane,s,partial);
  if(!liveArticle.isConnected||liveArticle.parentNode!==pane.messages){
    pane.messages.querySelector('.conversation-empty')?.remove();
    const firstCard=pane.messages.querySelector('.result-card');
    if(firstCard)pane.messages.insertBefore(liveArticle,firstCard);
    else pane.messages.append(liveArticle);
  }
  pane.lastLiveAt=performance.now();
  if(atEnd){
    if(pane.paneState)pane.paneState.wasAtEnd=true;
    requestAnimationFrame(()=>{if(pane.transcript.isConnected)pane.transcript.scrollTop=pane.transcript.scrollHeight;});
  }
}
function scheduleLiveRender(id){
  if(liveRenderTimers.has(id))return;
  const pane=panes.get(id);
  const elapsed=pane?performance.now()-(pane.lastLiveAt||0):32;
  const wait=Math.max(0,32-elapsed);
  const entry={timer:0,raf:0};
  entry.timer=setTimeout(()=>{
    entry.raf=requestAnimationFrame(()=>{
      liveRenderTimers.delete(id);
      renderLiveOnly(id);
    });
  },wait);
  liveRenderTimers.set(id,entry);
}
function updateConversation(id,scrollToEnd=false){
  cancelLiveRender(id);
  const pane=panes.get(id),s=sessions.get(id);if(!pane||!s)return;
  if(s.role==='side'){const caption=pane.root.querySelector('.chat-heading-text p');if(caption)caption.textContent=`${courses.get(s.courseId)?.title??'教学'} · 来源：${s.sourceDeleted?`${s.sourceDisplayName??'来源会话'} · 已删除`:name(sessions.get(s.sourceSessionId))}`;}
  const history=histories.get(id),stored=history?.messages??[],partial=partials.get(id);
  if(history?.contextUsage)pane.updateContextRing?.(history.contextUsage);
  const definitions=history?.conceptProjection?.currentConcepts??[];
  const ids=history?.conceptIds??definitions.map(c=>c.id);
  const concepts=s.role==='teacher'?conceptBadges(ids,history?.knownSet,definitions):null;
  pane.hasConcepts=Boolean(concepts);
  pane.conceptBar.hidden=!concepts||pane.headerFold?.isCollapsed?.();pane.conceptBar.replaceChildren(...(concepts?[concepts]:[]));
  if(concepts){
    const prevStates=pane.conceptStates,nextStates=new Map();
    for(const pill of concepts.querySelectorAll('.concept-pill[data-concept-id]')){
      const cid=pill.getAttribute('data-concept-id'),st=[...pill.classList].find(c=>c.startsWith('concept-')&&c!=='concept-pill')??'';
      nextStates.set(cid,st);
      if(prevStates&&prevStates.has(cid)&&prevStates.get(cid)!==st)pill.classList.add('concept-pulse');
    }
    pane.conceptStates=nextStates;
  }
  const atEnd=pane.transcript.isConnected&&pane.transcript.clientHeight>0
    ? (pane.transcript.scrollHeight-pane.transcript.scrollTop-pane.transcript.clientHeight<100)
    : (pane.paneState?.wasAtEnd??true);
  const finalized=s.role==='teacher'&&(reports.get(s.courseId)??[]).some(r=>r.teacherId===id);
  const locked=s.status==='closed'||finalized;
  const sessionExercises=Array.isArray(history?.exercises)?history.exercises:[];
  const rendered=[];
  const turns=[];
  const prevCount=pane.seenCount;
  const lastInherited=stored.findLastIndex(msg=>msg.inheritedFrom);
  const usedKeys=new Set();
  for(const [index,msg] of stored.entries()){
    const key=msg.id?`id:${msg.id}`:`idx:${index}:${msg.role}`;
    usedKeys.add(key);
    const tKey=msg.role==='assistant'&&msg.trace?traceCacheKey({...msg.trace,runId:msg.runId||msg.id}):'';
    const inc=Boolean(msg.incomplete);
    const cached=pane.msgCache.get(key);
    let article;
    if(cached&&cached.text===msg.text&&cached.incomplete===inc&&cached.traceKey===tKey&&cached.runId===(msg.runId??'')){
      article=cached.el;
    }else{
      const fresh=typeof prevCount==='number'&&index>=prevCount;
      const traceEl=msg.role==='assistant'&&msg.trace?messageTrace({...msg.trace,runId:msg.runId||msg.id}):null;
      const unescapeBreaks=msg.role==='user'&&/^(?:\[交互题作答\]|\[暂不作答\s*·\s*跳过交互题\])/.test(msg.text??'');
      article=el('article',{class:`message ${msg.role}${fresh?' msg-enter':''}`,...(msg.runId?{'data-run-id':msg.runId}:{})},el('div',{class:'message-label'},msg.role==='user'?'你':roleText[s.role],msg.incomplete?badge('未完成','warn'):null),traceEl,markdown(msg.text,{unescapeBreaks}),messageCopyBar(msg.text,msg.role));
      pane.msgCache.set(key,{text:msg.text,incomplete:inc,traceKey:tKey,runId:msg.runId??'',el:article});
    }
    rendered.push(article);
    if(msg.role==='user'){
      turns.push({el:article,prompt:msg.text,reply:'',createdAt:msg.createdAt});
    }else if(msg.role==='assistant'){
      const lastTurn=turns.at(-1);
      if(lastTurn&&!lastTurn.reply){lastTurn.reply=msg.text;if(!lastTurn.createdAt&&msg.createdAt)lastTurn.createdAt=msg.createdAt;}
      else turns.push({el:article,prompt:roleText[s.role],reply:msg.text,createdAt:msg.createdAt});
    }
    if(s.role==='side'&&index===lastInherited){
      pane.sideDivider??=el('div',{class:'side-origin-divider',role:'separator','aria-label':'从此处创建侧聊'},el('span',{},'从此处创建侧聊'));
      rendered.push(pane.sideDivider);
    }
  }
  for(const key of pane.msgCache.keys())if(!usedKeys.has(key))pane.msgCache.delete(key);
  pane.seenCount=stored.length;
  if(partial&&!stored.some(m=>m.runId===partial.runId&&m.role==='assistant')){
    rendered.push(syncLiveArticle(pane,s,partial));
    const lastTurn=turns.at(-1);
    if(lastTurn&&!lastTurn.reply&&partial.text)lastTurn.reply=partial.text;
  }else{pane.liveRunId=null;pane.liveArticle=null;}
  if(!rendered.length)rendered.push(el('div',{class:'conversation-empty'},icon(s.role==='main'?'logo':s.role==='side'?'branch':'file',27),el('h3',{},s.role==='main'?'你想学些什么？':s.role==='side'?'开始侧聊':'开始这个节点'),el('p',{class:'muted'},s.role==='main'?'告诉主教学你想学什么、已有基础，以及希望达到的程度。':s.role==='side'?'从来源会话的上下文继续讨论。':'提出问题或发送练习答案；完成后由你明确提交。')));
  reconcileChildren(pane.messages,[...rendered,...sessionCards(s)]);
  const dockSt=sessionExercises.length?dockStateFor(s.id,sessionExercises):null;
  const activeEx=dockSt?(sessionExercises.find(x=>x.id===dockSt.activeId)??sessionExercises[0]):null;
  const canLocateEx=Boolean(activeEx?.runId&&pane.messages.querySelector(`.message.assistant[data-run-id="${CSS.escape(activeEx.runId)}"]`));
  const dockSig=sessionExercises.length
    ? `${locked?1:0}|${exerciseFloat.floating?1:0}|${dockSt.activeId}|${dockSt.collapsed?1:0}|${canLocateEx?1:0}|${sessionExercises.map(e=>`${e.id}:${e.status}:${e.submission?.submittedAt??''}`).join(',')}`
    : 'empty';
  if(dockSig!==pane.lastDockSig){
    pane.lastDockSig=dockSig;
    renderExerciseDock(pane,s,sessionExercises,locked);
  }
  pane.updateTurnRail?.(turns);
  if(atEnd||scrollToEnd){
    if(pane.paneState)pane.paneState.wasAtEnd=true;
    requestAnimationFrame(()=>{if(pane.transcript.isConnected)pane.transcript.scrollTop=pane.transcript.scrollHeight;});
  }
  const list=taskFor(id),active=list.filter(moving),running=active.some(t=>t.status==='running');const latest=list.at(-1),failed=[...list].reverse().find(t=>['failed','interrupted','stopped'].includes(t.status));
  const hasPaused=active.some(t=>t.status==='paused'),showFailed=hasPaused||['failed','interrupted','stopped'].includes(latest?.status);
  const entries=active.filter(t=>t.status!=='running').map(t=>el('div',{class:'queue-item'},badge(taskText[t.status],t.status==='paused'?'warn':''),el('span',{title:t.command.text??t.command.type},t.command.text??(t.command.type==='report.review'?'自动审查报告':'提交报告')),t.command.type==='message.send'&&ib('edit','编辑待发消息',()=>editQueued(t)),ib('close','取消待发任务',act(async()=>{await command({type:'queue.cancel',taskId:t.id,expectedRevision:t.revision});await refreshTasks();}))));
  const error=failed&&showFailed?el('div',{class:'queue-item queue-error'},badge(taskText[failed.status],'warn'),el('span',{},failed.result?.error?.message??(typeof failed.result?.error==='string'?failed.result.error:'队列已暂停，原历史已保留。')),failed.status!=='stopped'&&ib('retry','重新发送这条请求',act(async()=>{if(!await confirmAction('重新发送？','将在当前对话重新发送这条失败的请求（不会新建对话，也不会撤销此前已保存的结果）。','重新发送'))return;rememberTask(await command({type:'task.retry',taskId:failed.id,confirm:true}));await refreshTasks();}))):null;
  pane.queue.replaceChildren(...[error,...entries,hasPaused?el('div',{class:'queue-resume'},btn('继续发送队列',act(async()=>{await command({type:'queue.resume',sessionId:id});await refreshTasks();}),'subtle')):null].filter(Boolean));
  if(pane.reportAction){pane.reportAction.textContent=finalized?'查看报告':'结束并提交报告';pane.reportAction.disabled=!finalized&&list.some(t=>t.command.type==='session.finish'&&moving(t));pane.refreshHeaderFold?.();}
  pane.queue.hidden=!pane.queue.childNodes.length;pane.stop.hidden=!running;const isDisabled=locked;pane.setDisabled?.(isDisabled,isDisabled?(finalized?'本次报告已提交；可从路线图打开新的教学。':'该会话已结束。'):undefined);pane.submit.disabled=isDisabled||pane.submit.dataset.sending==='true';
}
function editQueued(t){const input=el('textarea',{rows:4,value:t.command.text,'aria-label':'待发消息文本'});const dlg=modal('编辑待发消息',field('消息',input),[btn('保存',act(async()=>{await command({type:'queue.edit',taskId:t.id,expectedRevision:t.revision,text:input.value});dlg.close();await refreshTasks();}),'primary')]);}
async function openNextNodeDirectly(courseId,nodeId){
  const prepared=await query({type:'teacher.prepare',courseId,...(nodeId?{nodeId}:{})});
  const canAutoPick=prepared.predecessors.every(p=>p.reports.length===1);
  if(canAutoPick){
    const picked=Object.fromEntries(prepared.predecessors.map(p=>[p.node.id,p.reports[0].report.id]));
    const {session}=await command({type:'session.open-teacher',courseId,nodeId:prepared.node.id,selection:{fingerprint:prepared.fingerprint,reports:picked}});
    openSession(session);await refreshCatalog();return;
  }
  await startTeacher(courseId,nodeId);
}
function detourBanner(s,detour){
  const status=detour.status;
  const added=Array.isArray(detour.addedNodes)?detour.addedNodes:[];
  const beforeCount=added.filter(n=>n.placement==='before').length;
  const afterCount=added.filter(n=>n.placement==='after').length;
  const headBadges=[];
  if(status==='preparing')headBadges.push(el('span',{class:'detour-live-tag'},el('i',{class:'breathe-dot','aria-hidden':'true'}),'后台筹备中'));
  if(status==='ready'){
    if(beforeCount)headBadges.push(badge(`+${beforeCount} 节前置`,'accent'));
    if(detour.splitCurrentNode||afterCount)headBadges.push(badge('拆轻本节','accent'));
  }
  if(status==='applied')headBadges.push(badge('已生效','accent'));
  if(status==='failed')headBadges.push(badge('生成失败','warn'));

  const title=status==='preparing'?'正在后台准备前置补课方案…'
    :status==='ready'?'前置补课方案已就绪'
    :status==='applied'?'已应用前置补课路线'
    :'后台生成前置方案失败';
  const summary=status==='failed'
    ?(detour.error||'偏航方案未能生成，可重试或继续当前节点。')
    :(detour.summaryForStudent||detour.diagnosis?.studentSummary||'检测到前置基础缺口，已为你准备更平缓的路线方案。');

  const nodeChips=added.length?el('div',{class:'detour-nodes'},...added.map(n=>el('span',{class:`detour-node-chip ${n.placement}`},el('em',{},n.placement==='before'?'前置':'拆出'),n.title))):null;
  const dismissAction=act(async()=>{
    await command({type:'detour.dismiss',courseId:s.courseId,detourId:detour.id});
    const h=histories.get(s.id);if(h)h.detour=null;
    updateConversation(s.id);
    notice('已保留原路线，可继续当前节点学习。');
  });

  const actions=[];
  if(status==='preparing'){
    actions.push(btn('先继续本节',dismissAction,'subtle result-card-btn'));
  }else if(status==='ready'){
    actions.push(
      el('button',{type:'button',class:'button primary result-card-btn',onclick:act(async()=>{
        const applied=await command({type:'detour.apply',courseId:s.courseId,detourId:detour.id});
        await refreshCatalog();
        await loadConversation(s.id);
        notice('前置补课路线已生效，正在进入前置节点。');
        if(applied?.nextNodeId)await openNextNodeDirectly(s.courseId,applied.nextNodeId);
      })},icon('check',14),'应用并先学前置'),
      el('button',{type:'button',class:'button result-card-btn',onclick:()=>openRoute(s.courseId,'proposal')},icon('graph',14),'查看对比'),
      btn('先继续本节',dismissAction,'subtle result-card-btn'),
    );
  }else if(status==='applied'){
    actions.push(
      el('button',{type:'button',class:'button primary result-card-btn',onclick:act(()=>openNextNodeDirectly(s.courseId,detour.detourStartNodeId||detour.nodeId))},icon('right',14),'进入前置节点'),
    );
  }else if(status==='failed'){
    actions.push(
      el('button',{type:'button',class:'button primary result-card-btn',onclick:act(async()=>{
        const list=await query({type:'task.list',sessionId:`$detour:${s.courseId}`});
        const failedTask=[...list].reverse().find(t=>t.command?.type==='route.detour-patch'&&t.command?.detourId===detour.id&&['failed','interrupted','stopped'].includes(t.status));
        if(!failedTask){notice('未找到可重试的后台任务，请继续对话。');return;}
        rememberTask(await command({type:'task.retry',taskId:failedTask.id,confirm:true}));
        await loadConversation(s.id);
      })},icon('retry',14),'重试生成'),
      btn('忽略',dismissAction,'subtle result-card-btn'),
    );
  }

  return el('article',{class:`result-card detour-card detour-${status}`,'data-detour-id':detour.id},
    el('div',{class:'result-card-icon','aria-hidden':'true'},icon('graph',18)),
    el('div',{class:'detour-main'},
      el('div',{class:'detour-head'},el('strong',{},title),...headBadges),
      el('p',{class:'detour-summary'},summary),
      nodeChips,
      actions.length?el('div',{class:'detour-actions'},...actions):null,
    ),
  );
}
function sessionCards(s){
  const history=histories.get(s.id),cards=history?.cards??[],result=[];
  if(s.role==='teacher'&&history?.detour&&history.detour.status!=='dismissed'){
    result.push(detourBanner(s,history.detour));
  }
  for(const card of cards){
    if(card.type==='route'){
      const target=card.target==='proposal'?'proposal':card.target==='legacy-draft'?'legacy-draft':'draft';
      const latestCard=cards.filter(c=>c.type==='route'&&c.target===card.target).at(-1)?.id===card.id;
      const current=latestCard?histories.get(s.id)?.editors?.[target]:undefined,canvas=current?.history[current.cursor],revision=current?.revision??card.revision,nodeCount=canvas?.nodes.length??card.nodeCount;
      const state=!latestCard?'有较新修订':current?{editing:'待确认',applied:'已应用',stale:'已过期',rejected:'已拒绝'}[current.status]:courseRoutes.get(s.courseId)?.status==='frozen'&&target!=='proposal'?'已确认':'由你决定是否应用';
      const activeProposal=target==='proposal'&&current?.status==='editing';
      result.push(el('article',{class:'result-card'},el('div',{class:'result-card-icon','aria-hidden':'true'},icon('plan',18)),el('div',{class:'result-copy'},el('strong',{},canvas?.title||card.title||(target==='proposal'?'路线修订提案':'路线草案')),el('p',{},`修订 ${revision}${Number.isInteger(nodeCount)?` · ${nodeCount} 个节点`:''} · ${state}`)),el('div',{class:'result-card-actions'},el('button',{type:'button',class:'button primary result-card-btn',onclick:()=>openRoute(s.courseId,target),title:'打开路线草案'},icon('graph',14),target==='proposal'?'路线提案':'路线草案'),el('button',{type:'button',class:'button result-card-btn',onclick:()=>openKnownSet(s.courseId,'course',target==='proposal'?'proposal':'draft'),title:'查看概念草图'},icon('knownset',14),'概念草图'),activeProposal?ib('check','比较并确认提案',act(()=>openProposalDecision(s.courseId,revision,()=>openRoute(s.courseId,'proposal'),async()=>{await refreshCatalog();await loadConversation(s.id);}))):null,activeProposal?ib('close','拒绝此修订提案',act(async()=>{if(await confirmAction('拒绝此提案？','正式路线不会改变。','拒绝')){await command({type:'proposal.reject',courseId:s.courseId,expectedRevision:revision});await loadConversation(s.id);notice('提案已拒绝。');}})):null)));
    }
    if(card.type==='teaching.finish-suggested'&&s.role==='teacher'){
      const submitted=(reports.get(s.courseId)??[]).some(r=>r.teacherId===s.id);
      result.push(el('article',{class:'result-card'},el('div',{class:'result-card-icon','aria-hidden':'true'},icon('finish',18)),el('div',{class:'result-copy'},el('strong',{},submitted?'本次教学报告已提交':'建议结束本节点教学'),el('p',{},submitted?'可查看报告及审查状态。':'尚未提交，须由你确认。')),el('div',{class:'result-card-actions'},btn(submitted?'查看报告':'确认结束并提交',act(()=>finish(s)),submitted?'':'primary'))));
    }
    if(card.type==='file.authorization')result.push(el('article',{class:'result-card'},el('div',{class:'result-card-icon','aria-hidden':'true'},icon('file',18)),el('div',{class:'result-copy'},el('strong',{},'文件读取需要授权'),el('p',{},card.path)),el('div',{class:'result-card-actions'},ib('check','查看并授权此文件',act(()=>authorizeFile(s,card.path))))));
  }
  for(const r of reports.get(s.courseId)??[]){
    if(s.role!=='main'&&r.teacherId!==s.id||s.role==='side')continue;
    const criteria=r.payload?.criteria??[],outcome=criteria.some(c=>c.outcome==='not_met')?'验证未通过':criteria.length&&criteria.every(c=>c.outcome==='met')?'验证通过':'尚未验证';
    const acceptedCount=r.acceptedProposedConceptIds?.length??0;
    const proposedCount=r.payload?.proposedConcepts?.length??0;
    const proposedBadge=r.status==='merged'&&acceptedCount
      ?badge(`新补录 +${acceptedCount} 概念`,'accent')
      :r.status==='pending'&&proposedCount
      ?badge(`提议补录 ${proposedCount} 概念`,'warn')
      :null;
    result.push(el('article',{class:'result-card'},el('div',{class:'result-card-icon','aria-hidden':'true'},icon('finish',18)),el('div',{class:'result-copy'},el('strong',{},reportText[r.status]??r.status),el('p',{},`路线 v${r.routeVersion} · ${timeLabel(r.createdAt)}`),el('div',{class:'result-badges'},r.status==='merged'?badge(outcome,outcome==='验证通过'?'accent':'warn'):null,proposedBadge),r.reason?el('p',{},r.reason):null),el('div',{class:'result-card-actions'},btn('查看详情',()=>showReport(r),'subtle result-card-btn'),r.status==='merged'&&s.role==='teacher'?ib('right','打开当前主线节点',act(()=>startTeacher(s.courseId))):null)));
  }
  return result;
}
function proposedConceptsSection(report){
  const list=report.payload?.proposedConcepts??[];
  if(!list.length)return null;
  const acceptedSet=new Set(report.acceptedProposedConceptIds??[]);
  const conceptOutcomes={solid:'稳固',fragile:'薄弱',regressed:'回退',not_tested:'未检验'};
  return el('section',{class:'report-proposed-block'},
    el('h3',{},`动态补录概念（Known Set · ${list.length} 项）`),
    ...list.map(item=>{
      const statusBadge=report.status==='merged'
        ?(acceptedSet.has(item.id)?badge('已合入 Known Set','accent'):badge('审查未接纳',''))
        :report.status==='pending'?badge('待主教学审核','warn')
        :badge('未合入','');
      const outcomeLabel=item.outcome?conceptOutcomes[item.outcome]??item.outcome:'';
      return el('article',{class:`report-proposed-card${report.status==='merged'&&acceptedSet.has(item.id)?' accepted':''}`},
        el('div',{class:'report-proposed-head'},
          el('strong',{},item.name),
          statusBadge,
          outcomeLabel?badge(outcomeLabel,item.outcome==='solid'?'accent':item.outcome==='fragile'?'warn':''):null,
        ),
        item.scopeNote?el('p',{class:'muted small'},`范围：${item.scopeNote}`):null,
        item.reason?el('p',{class:'small'},`补录理由：${item.reason}`):null,
        item.note?el('p',{class:'small'},`掌握观察：${item.note}`):null,
        ...(item.evidence??[]).map(e=>el('blockquote',{},e.quote)),
      );
    }),
  );
}
function conceptAssessmentsSection(report,route){
  const list=report.payload?.conceptAssessments??[];
  if(!list.length)return null;
  const conceptMap=new Map((route?.concepts??[]).map(c=>[c.id,c.name]));
  const acceptedSet=new Set(report.acceptedProposedConceptIds??[]);
  const conceptOutcomes={solid:'稳固',fragile:'薄弱',regressed:'回退',not_tested:'未检验'};
  return el('details',{},
    el('summary',{},`概念掌握评估（${list.length} 项）`),
    el('div',{class:'report-concepts-list'},
      ...list.map(item=>el('div',{class:'report-concept-row'},
        el('div',{class:'report-proposed-head'},
          el('strong',{},conceptMap.get(item.conceptId)??item.conceptId),
          badge(conceptOutcomes[item.outcome]??item.outcome,item.outcome==='solid'?'accent':item.outcome==='fragile'||item.outcome==='regressed'?'warn':''),
          acceptedSet.has(item.conceptId)?badge('本节动态补录','accent'):null,
        ),
        item.note?el('p',{class:'small muted'},item.note):null,
      )),
    ),
  );
}
function showReport(report){
  const outcomes={met:'通过',not_met:'未通过',not_tested:'尚未检验'};
  const route=(routeHistories.get(report.courseId)??[]).find(r=>r.version===report.routeVersion)??courseRoutes.get(report.courseId);
  const node=route?.nodes.find(n=>n.id===report.nodeId);
  const content=el('div',{class:'form-stack'},el('h3',{},'节点完成情况'),report.payload.completionSummary?el('p',{},report.payload.completionSummary):null,el('p',{},reportText[report.status]??report.status),el('p',{class:'muted'},`路线 v${report.routeVersion} · ${timeLabel(report.createdAt)}`),el('p',{},report.payload.activityCompleted?'教学活动已完成':'教学活动尚未完成'),...report.payload.criteria.map(c=>el('section',{},el('h3',{},`标准 ${c.index+1} · ${outcomes[c.outcome]??c.outcome}`),node?.criteria[c.index]?el('p',{},node.criteria[c.index]):null,el('p',{},c.reason??''),...c.evidence.map(e=>el('blockquote',{},e.quote)))),proposedConceptsSection(report),conceptAssessmentsSection(report,route),el('details',{},el('summary',{},'学生学习过程'),learningProcessView(report)),report.reason?el('p',{},`审查意见：${report.reason}`):null);
  const dlg=modal('教学报告',content,[btn('刷新审查状态',act(async()=>{const data=await query({type:'report.list',courseId:report.courseId});reports.set(report.courseId,data.reports);const latest=data.reports.find(r=>r.id===report.id);if(latest)showReport(latest);updateConversation(report.teacherId);})),btn('关闭',()=>dlg.close())]);
}
async function finish(s){const existing=(reports.get(s.courseId)??[]).find(r=>r.teacherId===s.id);if(existing){showReport(existing);return;}if(!await confirmAction('结束并提交？','后端会保存本节点报告，并排队交给主教学审查。通过后也不会自动开始下一节点。','提交报告'))return;rememberTask(await command({type:'session.finish',sessionId:s.id}));await refreshTasks();}
function learningProcessView(report){
  const process=report.payload.learningProcess;
  return process?el('ol',{},process.map(item=>el('li',{},el('strong',{},item.topic),el('p',{},item.observation),...item.evidence.map(e=>el('blockquote',{},e.quote))))):el('div',{},el('p',{class:'muted'},'旧报告没有独立学习过程；以下保留原有判断理由与证据，不自动生成历史。'),...report.payload.criteria.map(c=>el('section',{},el('h4',{},`标准 ${c.index+1}`),el('p',{},c.reason),...c.evidence.map(e=>el('blockquote',{},e.quote)))));
}
async function startTeacher(courseId,nodeId){
  const prepared=await query({type:'teacher.prepare',courseId,...(nodeId?{nodeId}:{})}),choices={},checks=[],picks=[];
  const readField=(label,value)=>field(label,el('textarea',{readonly:true,rows:2,value:value||'未记录'}));
  const body=el('div',{class:'form-stack'},el('h3',{},'课程背景'),readField('总目标',prepared.course.goal),readField('已有基础',prepared.course.basis),readField('学习深度',prepared.course.depth),el('h3',{},'本次教学任务'),el('strong',{},prepared.node.title),readField('子目标',prepared.node.goal),el('ol',{},prepared.node.criteria.map(c=>el('li',{},c))),el('h3',{},'前序节点有效报告'),el('p',{class:'muted'},'每个节点选择一份已合并报告。完成情况默认进入上下文，学习过程仅按需读取。选择不会更改学习状态；创建后不再同步。'));
  const errorLine=el('p',{class:'error-text teacher-create-error',role:'alert'});
  for(const previous of prepared.predecessors){
    const statusLabel=previous.state?.status??previous.state?.progress??'未开始';
    const section=el('section',{class:'handoff-node'},el('h4',{},previous.node.title),el('p',{class:'muted'},`当前状态：${statusLabel}${previous.state?.needsRevalidation?' · 需重新验证':''}`));
    if(!previous.reports.length){
      const skipped=statusLabel==='已跳过';
      const check=el('input',{type:'checkbox',checked:skipped,'aria-label':`确认报告空缺：${previous.node.title}`});
      check.onchange=()=>{section.classList.remove('needs-attention');errorLine.textContent='';};
      checks.push({node:previous.node,control:check,section});
      choices[previous.node.id]=null;
      section.append(
        el('p',{},skipped?'该前序节点已跳过，无已合并报告（已默认勾选允许继续）。':'无符合条件的已合并报告。'),
        el('label',{},check,' 确认此节点报告空缺，继续创建'),
      );
    }else{
      const pick=el('select',{'aria-label':`有效报告：${previous.node.title}`},el('option',{value:''},'请选择一份报告'),...previous.reports.map(c=>el('option',{value:c.report.id},`路线 v${c.report.routeVersion} · ${timeLabel(c.report.createdAt)} · ${c.report.id.slice(0,8)}`))),preview=el('div',{});
      const update=()=>{choices[previous.node.id]=pick.value||null;const c=previous.reports.find(c=>c.report.id===pick.value);preview.replaceChildren();if(!c)return;preview.append(el('p',{class:'muted'},c.warning||'报告与当前节点目标、标准一致。当前学习状态以本页单独展示为准。'),el('details',{},el('summary',{},'查看节点完成情况'),el('p',{},c.report.payload.completionSummary??'旧报告没有独立完成摘要，按原始逐项结论展示。'),el('p',{},c.report.payload.activityCompleted?'教学活动已完成':'教学活动未完成'),...c.report.payload.criteria.map(item=>el('p',{},`${c.criteria[item.index]??`标准 ${item.index+1}`}：${{met:'通过',not_met:'未通过',not_tested:'未检验'}[item.outcome]}`))),el('details',{},el('summary',{},'查看学习过程'),learningProcessView(c.report)));};
      pick.onchange=()=>{update();section.classList.remove('needs-attention');errorLine.textContent='';};
      if(previous.reports.length===1)pick.value=previous.reports[0].report.id;
      update();
      picks.push({node:previous.node,control:pick,section});
      section.append(field('本次使用的有效报告',pick),preview);
    }
    body.append(section);
  }
  if(!prepared.predecessors.length)body.append(el('p',{class:'muted'},'这是第一个节点，没有前序报告。'));
  let creating=false;
  const create=btn('确认创建教学',act(async()=>{
    if(creating)return;
    for(const item of [...checks,...picks])item.section.classList.remove('needs-attention');
    const missingPick=picks.find(item=>!choices[item.node.id]);
    const missingCheck=checks.find(item=>!item.control.checked);
    const missing=missingPick??missingCheck;
    if(missing){
      errorLine.textContent=missingPick?`请先为「${missing.node.title}」选择有效报告。`:`请先勾选确认「${missing.node.title}」的报告空缺。`;
      missing.section.classList.add('needs-attention');
      missing.section.scrollIntoView({behavior:'smooth',block:'center'});
      missing.control.focus({preventScroll:true});
      return;
    }
    creating=true;create.disabled=true;errorLine.textContent='';
    try{
      const {session}=await command({type:'session.open-teacher',courseId,nodeId:prepared.node.id,selection:{fingerprint:prepared.fingerprint,reports:choices}});
      dlg.close();openSession(session);await refreshCatalog();
    }catch(error){
      errorLine.textContent=error.message+' 若资料已变化，请关闭窗口后重新打开。';
    }finally{
      creating=false;create.disabled=false;
    }
  }),'primary');
  const dlg=modal('创建节点教学',body,[errorLine,btn('取消',()=>dlg.close()),create]);dlg.classList.add('teacher-create-dialog');
}
async function authorizeFile(s,requested=''){
  const input=el('input',{value:requested,placeholder:'工作区相对路径或本机绝对路径','aria-label':'授权文件路径'});
  const dlg=modal('明确授权读取文件',el('div',{class:'form-stack'},el('p',{},`目标：${courses.get(s.courseId)?.title??'教学'} · ${roleText[s.role]} · ${s.id.slice(0,8)}`),field('单个文件',input),el('p',{class:'muted'},'此授权不扩展到目录、其他会话或侧聊。授权后可在设置中撤销。')),[btn('授权',act(async()=>{const path=input.value.trim();if(!path)return;try{await command({type:'file.authorize',sessionId:s.id,path,confirm:true});dlg.close();notice('已授权此会话读取文件。');}catch(error){if(error.code!=='FORBIDDEN'||!error.message.startsWith('需要用户逐文件确认'))throw error;dlg.close();if(await confirmAction('允许读取工作区外文件？',error.message,'仅授权这个文件')){await command({type:'file.authorize',sessionId:s.id,path,confirm:true,confirmExternal:true});notice('已保存逐文件授权。');}}}),'primary')]);
}
async function loadTree(courseId,path,container,version){
  try{const entries=await query({type:'file.tree',courseId,path:path||'.'});if(version!==navVersion)return;
    container.replaceChildren(...entries.map(item=>{
      const full=path?`${path}/${item.name}`:item.name;
      if(item.directory){const content=el('div',{class:'folder-children'});const d=el('details',{},el('summary',{},icon('files',16),item.name),content);d.ontoggle=()=>{if(d.open&&!content.childNodes.length)void loadTree(courseId,full,content,version);};return d;}
      const button=el('button',{type:'button',class:'tree-file',draggable:true,title:full,onclick:()=>{const id=`file:${courseId}:${full}`;if(ui.side.some(t=>t.id===id)){selectSideTab(id);return;}if(!ui.tabs.some(t=>t.id===id))ui.tabs.push({id,type:'file',courseId,path:full});selectTab(id);}},icon('file',15),el('span',{},item.name));
      button.ondragstart=e=>e.dataTransfer.setData('application/x-teacher-file',JSON.stringify({courseId,path:full}));return button;
    }));if(!entries.length)container.append(el('p',{class:'muted small'},'此目录为空。'));
  }catch(error){if(version===navVersion)container.replaceChildren(el('p',{class:'small error-text'},error.message));}
}
function excelColName(index){
  let n=index,name='';
  while(n>=0){name=String.fromCharCode(65+(n%26))+name;n=Math.floor(n/26)-1;}
  return name;
}
function renderSheetPreview(sheets){
  if(!sheets?.length)return el('p',{class:'muted'},'工作簿为空。');
  let active=0,zoom=1;
  const zoomLabel=el('span',{class:'viewer-zoom-label'},'100%');
  const tabBar=el('div',{class:'sheet-bottom-tabs',role:'tablist'});
  const body=el('div',{class:'sheet-table-wrap'});
  const applyZoom=()=>{body.style.zoom=String(zoom);zoomLabel.textContent=`${Math.round(zoom*100)}%`;};
  const toolbar=el('div',{class:'viewer-toolbar'},
    el('span',{class:'muted small'},'电子表格网格视图'),
    el('div',{class:'viewer-group'},
      ib('minus','缩小',()=>{zoom=Math.max(0.65,+(zoom-0.1).toFixed(2));applyZoom();}),
      zoomLabel,
      ib('plus','放大',()=>{zoom=Math.min(1.6,+(zoom+0.1).toFixed(2));applyZoom();}),
      ib('focus','重置 100%',()=>{zoom=1;applyZoom();})
    )
  );
  const draw=()=>{
    tabBar.replaceChildren(...sheets.map((s,i)=>el('button',{type:'button',role:'tab','aria-selected':String(i===active),class:`sheet-tab${i===active?' active':''}`,onclick:()=>{active=i;draw();}},s.name)));
    const cur=sheets[active];
    if(!cur.rows.length){body.replaceChildren(el('p',{class:'muted',style:'padding:16px'},'此工作表为空。'));return;}
    const colCount=Math.max(1,cur.rows.reduce((m,r)=>Math.max(m,r.length),0));
    const mergeStart=new Map(),mergeSkip=new Set();
    for(const m of cur.merges??[]){
      mergeStart.set(`${m.sr}:${m.sc}`,{rowspan:m.er-m.sr+1,colspan:m.ec-m.sc+1});
      for(let r=m.sr;r<=m.er;r++)for(let c=m.sc;c<=m.ec;c++)if(r!==m.sr||c!==m.sc)mergeSkip.add(`${r}:${c}`);
    }
    const colgroup=el('colgroup',{},el('col',{style:'width:46px'}),...Array.from({length:colCount},(_,c)=>el('col',{style:cur.colWidths?.[c]?`width:${cur.colWidths[c]}px`:''})));
    const thead=el('thead',{},el('tr',{},el('th',{class:'sheet-corner'},''),...Array.from({length:colCount},(_,c)=>el('th',{class:'sheet-colhead'},excelColName(c)))));
    const tbody=el('tbody',{},...cur.rows.map((r,rIdx)=>{
      const cells=[el('td',{class:'sheet-rownum'},String(rIdx+1))];
      for(let cIdx=0;cIdx<colCount;cIdx++){
        const key=`${rIdx}:${cIdx}`;
        if(mergeSkip.has(key))continue;
        const span=mergeStart.get(key);
        const val=r[cIdx]??'';
        const isNum=val!==''&&/^-?\d+(\.\d+)?%?$/.test(val.trim());
        cells.push(el('td',{class:`sheet-cell${rIdx===0?' is-header':''}${isNum?' is-num':''}`,...(span?{rowspan:span.rowspan,colspan:span.colspan}:{}),title:val},val));
      }
      return el('tr',{},...cells);
    }));
    body.replaceChildren(el('table',{class:'sheet-table'},colgroup,thead,tbody),cur.totalRows>cur.rows.length?el('p',{class:'muted small sheet-trunc'},`已展示前 ${cur.rows.length} 行（共 ${cur.totalRows} 行）。Agent 可按需读取任意行范围。`):null);
  };
  draw();
  return el('div',{class:'office-viewer sheet-preview'},toolbar,body,tabBar);
}
function renderSlidesPreview(slides){
  if(!slides?.length)return el('p',{class:'muted'},'演示文稿为空。');
  return el('div',{class:'slides-preview'},...slides.map(s=>el('article',{class:'slide-card'},
    el('header',{class:'slide-head'},badge(`Slide ${s.index}`,'accent'),el('h3',{},s.title||`第 ${s.index} 页`)),
    s.body?el('div',{class:'slide-body'},...s.body.split('\n').filter(Boolean).map(line=>el('p',{},line))):el('p',{class:'muted small'},'（本页无正文文本）'),
    s.notes?el('details',{class:'slide-notes'},el('summary',{},'演讲者备注'),el('p',{},s.notes)):null
  )));
}
function renderCodePreview(text){
  const lines=text.split(/\r?\n/);
  const list=el('ol',{class:'code-lines'},...lines.map(l=>el('li',{},el('span',{},l||' '))));
  return el('div',{class:'code-preview'},list);
}
function renderPreview(container,tab){
  const abort=new AbortController();let blob;
  const kindBadge=badge('资料预览');
  const content=el('div',{class:'file-preview'},el('p',{class:'muted'},'正在读取预览…'));
  container.append(el('header',{class:'content-head'},el('div',{},el('p',{class:'eyebrow'},'只读资料'),el('h2',{},tabTitle(tab))),kindBadge),content);
  void (async()=>{
    try{
      const result=await query({type:'file.preview',courseId:tab.courseId,path:tab.path});
      if(abort.signal.aborted)return;
      const kindMap={pdf:'PDF',docx:'Word',sheet:'Excel / 表格',slides:'PowerPoint',image:'图片',text:/\.md$/i.test(tab.path)?'Markdown':'代码 / 文本'};
      kindBadge.textContent=kindMap[result.kind]??'只读资料';
      if(result.kind==='sheet'){content.replaceChildren(renderSheetPreview(result.sheets));return;}
      const data=bytes(result.base64);
      if(result.kind==='docx'){await docxPreview(data,content,abort.signal);return;}
      if(result.kind==='slides'){await pptxPreview(data,content,abort.signal,()=>renderSlidesPreview(result.slides));return;}
      if(result.mime.startsWith('image/')){blob=URL.createObjectURL(new Blob([data],{type:result.mime}));content.replaceChildren(el('img',{src:blob,alt:tabTitle(tab)}));}
      else if(result.mime==='application/pdf')await pdfPreview(data,content,abort.signal);
      else{const text=new TextDecoder('utf-8',{fatal:true}).decode(data);content.replaceChildren(/\.(md|markdown)$/i.test(tab.path)?markdown(text):renderCodePreview(text));}
    }catch(error){if(!abort.signal.aborted)content.replaceChildren(el('p',{class:'error-text'},`无法预览：${error.message}`));}
  })();
  return()=>{abort.abort();if(blob)URL.revokeObjectURL(blob);};
}
const darkMedia=matchMedia('(prefers-color-scheme: dark)');
function isDarkNow(){const t=document.documentElement.dataset.theme;return t==='dark'||(t!=='light'&&darkMedia.matches);}
function syncThemeToggle(){const dark=isDarkNow(),label=dark?'切换到浅色模式':'切换到深色模式';themeToggle.replaceChildren(icon(dark?'sun':'moon',16));themeToggle.title=label;themeToggle.setAttribute('aria-label',label);}
darkMedia.addEventListener('change',syncThemeToggle);
async function toggleTheme(){
  const next=isDarkNow()?'light':'dark';
  applyTheme(next,settings?.themeStyle??document.documentElement.dataset.themeStyle??'vercel');
  if(connected&&settings){try{settings=await command({type:'settings.update',expectedRevision:settings.revision,patch:{theme:next}});}catch{}}
}
function applyTheme(value,style='vercel'){document.documentElement.dataset.theme=value??'system';document.documentElement.dataset.themeStyle=style;syncBrandTheme();syncThemeToggle();}
async function showSettings(){
  if(!connected){showConnect();return;}settings=await query({type:'settings.get'});
  const protocols=[
    ['openai-completions','OpenAI Chat Completions (兼容)'],
    ['openai-responses','OpenAI Responses API'],
    ['anthropic-messages','Anthropic Messages'],
    ['google-generative-ai','Google Gemini API'],
  ];
  const protocolLabel=Object.fromEntries(protocols);
  const presets={
    custom:{label:'自定义',api:'',baseUrl:'',placeholder:'例如 gpt-4.1 / deepseek-chat'},
    openai:{label:'OpenAI',api:'openai-completions',baseUrl:'https://api.openai.com/v1',placeholder:'例如 gpt-4.1'},
    deepseek:{label:'DeepSeek',api:'openai-completions',baseUrl:'https://api.deepseek.com/v1',placeholder:'例如 deepseek-chat'},
    anthropic:{label:'Anthropic Claude',api:'anthropic-messages',baseUrl:'https://api.anthropic.com',placeholder:'例如 claude-sonnet-4-5'},
    google:{label:'Google Gemini',api:'google-generative-ai',baseUrl:'https://generativelanguage.googleapis.com/v1beta',placeholder:'例如 gemini-2.5-pro'},
    glm:{label:'智谱 GLM',api:'openai-completions',baseUrl:'https://open.bigmodel.cn/api/paas/v4',placeholder:'例如 glm-4.7-flash'},
    modelscope:{label:'魔搭 ModelScope',api:'openai-completions',baseUrl:'https://api-inference.modelscope.cn/v1',placeholder:'例如 deepseek-ai/DeepSeek-V4.1-Flash'},
    ollama:{label:'Ollama (本地)',api:'openai-completions',baseUrl:'http://localhost:11434/v1',placeholder:'例如 qwen2.5:14b'},
  };
  const legacyDefaults={
    deepseek:{api:'openai-completions',baseUrl:'https://api.deepseek.com/v1'},
    groq:{api:'openai-completions',baseUrl:'https://api.groq.com/openai/v1'},
    glm:{api:'openai-completions',baseUrl:'https://open.bigmodel.cn/api/paas/v4'},
    modelscope:{api:'openai-completions',baseUrl:'https://api-inference.modelscope.cn/v1'},
  };
  const savedModel=settings.model;
  const initApi=savedModel?.api??legacyDefaults[savedModel?.provider]?.api??'openai-completions';
  const initBaseUrl=savedModel?.baseUrl??legacyDefaults[savedModel?.provider]?.baseUrl??'';
  const initModel=savedModel?.model??'';
  const themeStyle=el('select',{'aria-label':'主题风格'},[['vercel','Vercel'],['caffeine','Caffeine']].map(([value,label])=>el('option',{value,selected:value===(settings.themeStyle??'vercel')},label)));
  const theme=el('select',{'aria-label':'明暗模式'},[['system','跟随系统'],['light','浅色'],['dark','深色']].map(([value,label])=>el('option',{value,selected:value===settings.theme},label)));
  const concurrency=el('input',{type:'number',min:1,max:16,value:settings.concurrency,'aria-label':'最大并发请求'});
  const preset=el('select',{'aria-label':'快速填入预设'},Object.entries(presets).map(([value,p])=>el('option',{value},p.label)));
  const matchedPreset=Object.entries(presets).find(([k,p])=>k!=='custom'&&p.api===initApi&&p.baseUrl===initBaseUrl)?.[0]??'custom';
  preset.value=matchedPreset;
  const protocol=el('select',{'aria-label':'模型协议'},protocols.map(([value,label])=>el('option',{value,selected:value===initApi},label)));
  const baseUrlInput=el('input',{type:'url',value:initBaseUrl,placeholder:'https://api.openai.com/v1','aria-label':'API Base URL'});
  const modelInput=el('input',{type:'text',value:initModel,placeholder:presets[matchedPreset].placeholder,'aria-label':'模型名称'});
  const secret=el('input',{type:'password',autocomplete:'off','aria-label':'API Key'});
  const searchProviders=[
    ['none','关闭联网搜索'],
    ['exa','Exa（推荐 · 技术与论文搜索极准）'],
    ['tavily','Tavily（综合稳定 · 含免费额度）'],
    ['bocha','博查 Bocha（中文资料与国内站点推荐）'],
    ['searxng','SearXNG（自托管 · 无需 API Key）'],
  ];
  const initSearchProvider=settings.search?.provider??'none';
  const searchProviderSelect=el('select',{'aria-label':'搜索引擎'},searchProviders.map(([value,label])=>el('option',{value,selected:value===initSearchProvider},label)));
  const searchBaseUrlInput=el('input',{type:'url',value:settings.search?.baseUrl??'',placeholder:'https://searx.example.com','aria-label':'SearXNG 服务地址'});
  const searchSecret=el('input',{type:'password',autocomplete:'off','aria-label':'搜索 API Key'});
  const searchBaseUrlField=field('SearXNG 服务地址',searchBaseUrlInput);
  const searchSecretField=field('搜索 API Key',searchSecret);
  const syncSearchFields=()=>{
    const sp=searchProviderSelect.value;
    searchBaseUrlField.hidden=sp!=='searxng';
    searchSecretField.hidden=!['exa','tavily','bocha'].includes(sp);
    if(['exa','tavily','bocha'].includes(sp)){
      const hasKey=Boolean(settings.searchKeyConfiguredByProvider?.[sp]);
      searchSecret.placeholder=hasKey?'已配置，留空保持不变；输入新值则更新':`输入 ${sp.toUpperCase()} API Key（仅存本机 auth.json）`;
    }
  };
  searchProviderSelect.onchange=syncSearchFields;
  syncSearchFields();
  const status=el('p',{class:'muted small'}),grants=el('div',{class:'grant-list'});
  const resultLine=el('p',{class:'settings-test-result small',role:'status','aria-label':'最新连接测试结果'});
  let saving=false,pending=false,cancelConfirmation,testError='';
  const latest=()=>[...tasks.values()].filter(t=>t.sessionId==='$connection-test').at(-1);
  const currentProvider=()=>secret.value.trim()?'custom':(settings.model?.provider||'custom');
  const isLocalUrl=url=>{try{const h=new URL(url.trim()).hostname;return h==='localhost'||h==='127.0.0.1'||h==='::1'||h==='[::1]';}catch{return false;}};
  const hasSavedKey=()=>{const p=settings.model?.provider;return Boolean((p&&settings.keyConfiguredByProvider?.[p])||settings.keyConfiguredByProvider?.custom||settings.keyConfigured);};
  const hasTestInputs=()=>protocol.value&&baseUrlInput.value.trim()&&modelInput.value.trim()&&(secret.value.trim()||hasSavedKey()||isLocalUrl(baseUrlInput.value));
  const refreshControls=()=>{test.disabled=pending||!hasTestInputs()||['queued','running'].includes(latest()?.status);saveButton.disabled=saving;};
  const update=()=>{
    const task=latest(),error=task?.result?.error,selection=task?.model;
    const message=testError||(!task?'尚未测试连接。':[
      task.result?.data?.connected?'连接成功':taskText[task.status],
      selection?`${selection.model}${selection.api?` (${selection.api})`:''}`:'',
      typeof error==='string'?error:error?.message,
    ].filter(Boolean).join(' · '));
    resultLine.textContent=message;resultLine.title=message;refreshControls();
  };
  function showKeyState(){secret.placeholder=hasSavedKey()?'已配置，留空保持不变；输入新值则更新':'输入 API Key（本地模型如 Ollama 可留空）';}
  function showSaved(){
    const selection=settings.model;
    if(!selection){status.textContent='尚未保存模型设置。';return;}
    const proto=selection.api?` · ${protocolLabel[selection.api]??selection.api}`:'';
    const url=selection.baseUrl?` · ${selection.baseUrl}`:'';
    status.textContent=`当前已保存：${selection.model}${proto}${url}`;
  }
  const saveButton=btn('保存设置',act(async()=>{
    const apiKey=secret.value.trim(),baseUrl=baseUrlInput.value.trim(),modelName=modelInput.value.trim(),api=protocol.value;
    const hasModelFields=Boolean(baseUrl||modelName);
    if(hasModelFields&&(!baseUrl||!modelName))throw new Error('请同时填写 API Base URL 和模型名称。');
    const sp=searchProviderSelect.value,sUrl=searchBaseUrlInput.value.trim(),sKey=searchSecret.value.trim();
    if(sp==='searxng'&&!sUrl)throw new Error('选择 SearXNG 时请填写服务地址。');
    const providerId=currentProvider();
    const searchPatch={provider:sp,...(sp==='searxng'&&sUrl?{baseUrl:sUrl}:{})};
    const patch={themeStyle:themeStyle.value,theme:theme.value,concurrency:Number(concurrency.value),search:searchPatch,...(hasModelFields?{model:{provider:providerId,model:modelName,api,baseUrl}}:{})};
    saving=true;themeStyle.disabled=theme.disabled=preset.disabled=protocol.disabled=baseUrlInput.disabled=modelInput.disabled=secret.disabled=searchProviderSelect.disabled=searchBaseUrlInput.disabled=searchSecret.disabled=true;refreshControls();
    try{
      settings=await command({type:'settings.update',expectedRevision:settings.revision,patch,...(apiKey?{apiKey,apiKeyProvider:providerId}:{}),...(sKey&&['exa','tavily','bocha'].includes(sp)?{searchApiKey:sKey,searchApiKeyProvider:sp}:{})});
      secret.value='';searchSecret.value='';applyTheme(settings.theme,settings.themeStyle);showKeyState();showSaved();syncSearchFields();notice('设置已保存。');
    }finally{saving=false;themeStyle.disabled=theme.disabled=preset.disabled=protocol.disabled=baseUrlInput.disabled=modelInput.disabled=secret.disabled=searchProviderSelect.disabled=searchBaseUrlInput.disabled=searchSecret.disabled=false;refreshControls();}
  }),'primary');
  const test=btn('测试模型连接',act(async()=>{
    const selection={provider:currentProvider(),model:modelInput.value.trim(),api:protocol.value,baseUrl:baseUrlInput.value.trim()};
    const draftKey=secret.value.trim();
    pending=true;refreshControls();
    try{
      if(!await confirmActionAfterSettings(`将向 ${selection.baseUrl} 的 ${selection.model} 发出一次请求，可能产生费用。`))return;
      if(!hasTestInputs())throw new Error('请填写协议、API Base URL、模型名称及 API Key 后重新发起测试。');
      testError='';
      const task=await command({type:'settings.test',confirm:true,draft:{selection,...(draftKey?{apiKey:draftKey}:{})}});
      rememberTask(task);
    }catch(error){testError=error.message;}finally{pending=false;update();}
  }));
  const dlg=modal('设置',el('div',{class:'form-stack'},
    field('主题风格',themeStyle),
    field('明暗模式',theme),
    field('最大并发请求',concurrency),
    field('快速填入预设',preset),
    field('模型协议',protocol),
    field('API Base URL',baseUrlInput),
    field('模型名称',modelInput),
    field('API Key',secret),
    status,
    el('div',{class:'settings-tests'},test,resultLine),
    el('h3',{},'联网搜索'),
    field('搜索引擎',searchProviderSelect),
    searchBaseUrlField,
    searchSecretField,
    el('h3',{},'已授权文件'),
    grants
  ),[btn('关闭',()=>dlg.close()),saveButton],()=>{secret.value='';searchSecret.value='';cancelConfirmation?.();if(settingsTaskView===update)settingsTaskView=undefined;});
  function confirmActionAfterSettings(text){const answer=el('div',{class:'inline-confirm'},el('p',{},text));return new Promise(resolve=>{const done=ok=>{answer.remove();cancelConfirmation=undefined;resolve(ok);};cancelConfirmation=()=>done(false);answer.append(btn('取消',()=>done(false)),btn('明确发起测试',()=>done(true),'primary'));resultLine.after(answer);});}
  preset.onchange=()=>{
    cancelConfirmation?.();
    const p=presets[preset.value];
    if(p&&preset.value!=='custom'){protocol.value=p.api;baseUrlInput.value=p.baseUrl;modelInput.placeholder=p.placeholder;}
    refreshControls();
  };
  protocol.onchange=()=>{cancelConfirmation?.();refreshControls();};
  baseUrlInput.oninput=()=>{cancelConfirmation?.();refreshControls();};
  modelInput.oninput=()=>{cancelConfirmation?.();refreshControls();};
  secret.oninput=()=>{cancelConfirmation?.();refreshControls();};
  settingsTaskView=update;showKeyState();showSaved();update();
  await Promise.allSettled([...sessions.values()].filter(s=>courses.get(s.courseId)?.workspace).map(async s=>{for(const grant of await query({type:'file.grants',sessionId:s.id})){const row=el('div',{class:'grant-row'},el('span',{},`${courses.get(s.courseId)?.title} · ${name(s)} · ${grant.path}`));row.append(ib('close','撤销文件授权',act(async()=>{await command({type:'file.revoke',sessionId:s.id,path:grant.path});row.remove();notice('已撤销授权。');})));grants.append(row);}}));
  if(!grants.childNodes.length)grants.append(el('p',{class:'muted small'},'没有已保存的授权。'));
}
async function loadConversation(id){
  const version=(detailsVersion.get(id)??0)+1;detailsVersion.set(id,version);
  const [history,cards]=await Promise.all([query({type:'conversation.get',sessionId:id}),query({type:'card.list',sessionId:id})]);
  const editorTargets=[...new Set(cards.filter(c=>c.type==='route'&&['draft','proposal'].includes(c.target)).map(c=>c.target))];
  const editors=Object.fromEntries(await Promise.all(editorTargets.map(async target=>[target,await query({type:'editor.get',courseId:history.session.courseId,target}).catch(()=>null)])));
  if(detailsVersion.get(id)!==version||!sessions.has(id))return;
  histories.set(id,{...history,cards,editors});sessions.set(id,history.session);const part=partials.get(id);if(part&&(part.done||history.messages.some(m=>m.runId===part.runId&&m.role==='assistant')))partials.delete(id);updateConversation(id);
}
async function refreshTasks(){const list=await query({type:'task.list'});for(const task of list)rememberTask(task);for(const id of panes.keys())updateConversation(id);if(ui.nav==='chat')renderLeft();}
function refreshCatalog(){
  refreshChain=refreshChain.catch(()=>{}).then(async()=>{
    const {courses:list}=await query({type:'course.list'}),all=await Promise.all(list.map(async c=>{const [s,r,p,h]=await Promise.allSettled([query({type:'session.list',courseId:c.id}),query({type:'route.get',courseId:c.id}),query({type:'report.list',courseId:c.id}),query({type:'route.history',courseId:c.id})]);return {c,s:s.value?.sessions??[],r:r.value?.route,p:p.value?.reports??[],h:h.value?.routes??[]};}));
    courses.clear();const seen=new Set();for(const {c,s,r,p,h} of all){courses.set(c.id,c);for(const item of s){sessions.set(item.id,item);seen.add(item.id);}if(r)courseRoutes.set(c.id,r);else courseRoutes.delete(c.id);reports.set(c.id,p);routeHistories.set(c.id,h.filter(route=>route.status==='frozen'));}
    for(const id of sessions.keys())if(!seen.has(id))sessions.delete(id);
    if(!courses.has(ui.course))ui.course=null;
    normalizeSideTabs();
    for(const t of ui.tabs)if(t.sessionId&&!sessions.has(t.sessionId))t.sessionId=null;
    ui.tabs=ui.tabs.filter(t=>t.type==='session'||t.type==='knownset'||courses.has(t.courseId));
    ui.side=ui.side.filter(t=>t.type==='knownset'||(t.type==='session'?sessions.has(t.sessionId):courses.has(t.courseId)));
    if(!ui.side.some(t=>t.id===ui.sideActive))ui.sideActive=ui.side.at(-1)?.id??null;repairTabs();
    renderRail();renderTabs();renderSideTabs();if(ui.nav==='chat'||!left.childNodes.length)renderLeft();for(const id of panes.keys())updateConversation(id);save();
  });return refreshChain;
}
function refreshSoon(){clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>void refreshCatalog().catch(()=>{}),90);}
function receive(event,replay=false){
  if(event.instanceId!==instance||event.sequence<=sequence)return;sequence=event.sequence;
  const id=event.sessionId;
  if(event.type==='session.presentation-changed'){if(sessions.has(event.session.id))refreshPresentation(event.session);return;}
  if(event.type==='task.changed'){rememberTask(event.task);if(!replay){if(event.task.sessionId==='$connection-test')settingsTaskView?.();updateConversation(event.task.sessionId);if(ui.nav==='chat')renderLeft();}return;}
  if(event.type==='run.started')partials.set(id,{runId:event.runId,text:'',thinking:'',startedAt:Date.now(),thinkingEndedAt:null,searched:[],opened:[],activeTool:null});
  if(event.type==='thinking.delta'){
    const p=partials.get(id);
    if(p?.runId===event.runId){p.thinking=(p.thinking||'')+event.delta;p.thinkingEndedAt=null;}
    else partials.set(id,{runId:event.runId,text:'',thinking:event.delta,startedAt:Date.now(),thinkingEndedAt:null,searched:[],opened:[],activeTool:null});
  }
  if(event.type==='tool.started'){
    const p=partials.get(id);
    if(p?.runId===event.runId){p.activeTool={name:event.toolName,query:event.query,url:event.url};p.thinkingEndedAt=null;}
  }
  if(event.type==='tool.completed'){
    const p=partials.get(id);
    if(p?.runId===event.runId){
      p.activeTool=null;
      for(const item of event.searched??[]){if(!p.searched.some(x=>x.url===item.url))p.searched.push(item);}
      for(const item of event.opened??[]){if(!p.opened.some(x=>x.url===item.url))p.opened.push(item);}
    }
  }
  if(event.type==='message.delta'){
    const previous=partials.get(id);
    const next=previous?.runId===event.runId?previous:{runId:event.runId,text:'',thinking:'',startedAt:Date.now(),thinkingEndedAt:null,searched:[],opened:[],activeTool:null};
    next.text+=event.delta;
    if(!next.thinkingEndedAt&&event.delta.trim())next.thinkingEndedAt=Date.now();
    partials.set(id,next);
  }
  if(event.type==='message.completed'){
    const previous=partials.get(id);
    partials.set(id,{...(previous?.runId===event.runId?previous:{}),runId:event.runId,text:event.text,trace:event.trace,done:true,activeTool:null,thinkingEndedAt:previous?.thinkingEndedAt||Date.now()});
  }
  if(event.type==='exercise.created'||event.type==='exercise.updated'){
    if(event.exercise&&id){
      if(event.exercise.status!=='pending')exerciseDrafts.delete(event.exercise.id);
      if(upsertLocalExercise(id,event.exercise)){if(!replay)updateConversation(id);}
      else if(!replay)void loadConversation(id).catch(()=>{});
    }
    return;
  }
  if(event.type==='detour.updated'){
    if(id&&event.detour){
      const h=histories.get(id);
      if(h){h.detour=event.detour.status==='dismissed'?null:event.detour;if(!replay)updateConversation(id);}
      else if(!replay)void loadConversation(id).catch(()=>{});
    }
    if(!replay&&(event.detour?.status==='ready'||event.detour?.status==='applied'))refreshSoon();
    return;
  }
  if(event.type==='run.failed'){const p=partials.get(id);if(p&&(!event.runId||p.runId===event.runId))partials.delete(id);}
  if(event.type==='run.completed'){const p=partials.get(id);if(p){p.done=true;p.activeTool=null;}}
  if(replay)return;
  if(event.type==='data.deleted'){removeLocal(event.courseId,id);refreshSoon();return;}
  if(['message.delta','thinking.delta','tool.started','tool.completed'].includes(event.type)){scheduleLiveRender(id);return;}
  if(event.type==='run.started'){updateConversation(id);void loadConversation(id).catch(()=>{});return;}
  if(id&&['run.started','run.completed','run.failed','message.completed','card.created','card.updated','session.compacted'].includes(event.type))void loadConversation(id).catch(()=>{});
  if(event.type.startsWith('session.')||event.type==='course.updated'||event.type==='report.updated'||event.type==='card.route-applied'||event.type==='progress.changed')refreshSoon();
}
async function refreshVisible(){await Promise.allSettled([...new Set([activeSession()?.id,sideSession()?.id].filter(Boolean))].map(loadConversation));}
async function connect(token){
  controller?.abort();setToken(token);const state=await query({type:'backend.state',after:0});const saved=read(key,null);
  if(instance!==state.instanceId){paneCleanups.main?.();paneCleanups.side?.();paneCleanups.main=paneCleanups.side=null;for(const id of [...liveRenderTimers.keys()])cancelLiveRender(id);ui=saved?.instance===state.instanceId?{...empty(),...saved.ui}:empty();normalizeSideTabs();instance=state.instanceId;sequence=0;tasks.clear();partials.clear();histories.clear();exerciseDrafts.clear();exerciseDockState.clear();for(const p of panes.values())p.headerFold?.dispose?.();panes.clear();renderedIds.main=null;renderedIds.side=null;}
  for(const task of state.tasks)rememberTask(task);for(const event of state.events)receive(event,true);sequence=state.sequence;
  setConnection(true);sessionStorage.setItem('teacher-local-token',token);settings=await query({type:'settings.get'});applyTheme(settings.theme,settings.themeStyle);syncPermissionButtons();
  await refreshCatalog();renderAll(true);await refreshVisible();app.setAttribute('aria-busy','false');save();
  controller=new AbortController();void stream(controller);
}
async function stream(owner){
  if(streaming===owner)return;streaming=owner;
  while(!owner.signal.aborted){
    try{await consumeEvents(sequence,owner.signal,async(type,value)=>{
      if(type==='snapshot'){
        const state=value.data;if(!state||state.instanceId!==instance){owner.abort();setConnection(false);void connect(sessionStorage.getItem('teacher-local-token')??'').catch(()=>showConnect());return;}
        if(state.gap)partials.clear();for(const t of state.tasks)rememberTask(t);for(const event of state.events)receive(event,true);sequence=state.sequence;settingsTaskView?.();setConnection(true);await refreshCatalog();await refreshVisible();
      }else receive(value);
    });}catch(error){if(owner.signal.aborted)break;if(error.code==='AUTH'){setConnection(false);showConnect();break;}}
    if(owner.signal.aborted)break;setConnection(false);await new Promise(r=>setTimeout(r,1250));
  }
}
function showConnect(){
  const input=el('input',{type:'password',autocomplete:'off',placeholder:'粘贴本进程令牌','aria-label':'本进程令牌'}),error=el('p',{class:'error-text','aria-live':'polite'});
  const enter=act(async()=>{if(!input.value.trim())return;connectButton.disabled=true;try{await connect(input.value.trim());dlg.close();input.value='';}catch(e){error.textContent=e.message;}finally{connectButton.disabled=false;}});
  const connectButton=btn('连接工作台',enter,'primary');input.onkeydown=e=>{if(e.key==='Enter')void enter();};
  const dlg=modal('连接本地服务',el('div',{class:'form-stack'},el('p',{class:'muted'},'请输入运行 npm run start:backend 的终端中显示的本进程令牌。后端重启后需要使用新令牌。'),field('本进程令牌',input),error),[connectButton]);
}
syncThemeToggle();renderAll(true);app.setAttribute('aria-busy','false');
setInterval(()=>{
  for(const node of document.querySelectorAll('[data-live-since]')){
    const since=Number(node.getAttribute('data-live-since'));
    if(!Number.isFinite(since))continue;
    node.textContent=`思考中… ${Math.max(1,Math.floor((Date.now()-since)/1000))}s`;
  }
},1000);
const existing=sessionStorage.getItem('teacher-local-token')??'';void connect(existing).catch(()=>showConnect());
