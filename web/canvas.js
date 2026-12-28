import { conceptBadges } from './content.js';
import { query,command } from './api.js';
import { el,icon,ib,btn,badge,field,modal,notice,act,createHeaderFold } from './dom.js';

const svgNS='http://www.w3.org/2000/svg';
function svg(tag,attrs={}){const n=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);return n;}
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const clean=n=>({id:n.id,title:n.title,goal:n.goal,criteria:[...n.criteria],...(n.conceptIds?{conceptIds:[...n.conceptIds]}:{}),...(n.referenceQuotes?.length?{referenceQuotes:n.referenceQuotes}:{})});
export function fromRoute(route){return {title:route.title??'',goal:route.goal??'',depth:route.depth??'',...(route.concepts?{concepts:structuredClone(route.concepts)}:{}),...(route.conceptRelations?{conceptRelations:structuredClone(route.conceptRelations)}:{}),nodes:route.nodes.map(clean),edges:route.nodes.flatMap((n,i)=>(n.dependencies??(i?[route.nodes[i-1].id]:[])).map(from=>({from,to:n.id})))};}
function numberNodes(canvas){const ids=new Set(canvas.nodes.map(n=>n.id)),next=new Map(),previous=new Set();for(const e of canvas.edges){if(!ids.has(e.from)||!ids.has(e.to)||next.has(e.from)||previous.has(e.to))return new Map();next.set(e.from,e.to);previous.add(e.to);}const starts=canvas.nodes.filter(n=>!previous.has(n.id));if(starts.length!==1)return new Map();const result=new Map();let id=starts[0].id;while(id&&!result.has(id)){result.set(id,result.size+1);id=next.get(id);}return result.size===ids.size&&!id?result:new Map();}
function removeNode(data,id){const incoming=data.edges.filter(e=>e.to===id),outgoing=data.edges.filter(e=>e.from===id);data.nodes=data.nodes.filter(n=>n.id!==id);data.edges=data.edges.filter(e=>e.from!==id&&e.to!==id);if(incoming.length===1&&outgoing.length===1&&incoming[0].from!==outgoing[0].to)data.edges.push({from:incoming[0].from,to:outgoing[0].to});}
const targets={formal:'正式路线',draft:'路线草案',proposal:'修订提案','legacy-draft':'路线草案'};
const editorStatus={editing:'待确认',stale:'基线已过期',applied:'已应用',rejected:'已拒绝'};
function affected(formal,canvas,states){return canvas.nodes.filter(n=>{const b=formal?.nodes.find(o=>o.id===n.id),state=states.find(s=>s.nodeId===n.id);return b&&state&&state.status!=='未开始'&&(b.goal!==n.goal||JSON.stringify(b.criteria)!==JSON.stringify(n.criteria));});}
function decisions(title,message,impact,save,extra){
  const selectors=impact.map(n=>[n.id,el('select',{'aria-label':`${n.title} 的学习状态`},el('option',{value:''},'请选择'),el('option',{value:'keep'},'保留当前状态'),el('option',{value:'revalidate'},'需重新验证'))]);
  const submit=btn('确认应用',act(async()=>{if(selectors.some(([,s])=>!s.value))throw new Error('请为每个受影响节点选择学习状态。');submit.disabled=true;try{await save(Object.fromEntries(selectors.map(([id,s])=>[id,s.value])));dlg.close();}finally{submit.disabled=false;}}),'primary');
  const dlg=modal(title,el('div',{class:'form-stack'},el('p',{},message),extra,...selectors.map(([,s],i)=>field(impact[i].title,s))),[btn('取消',()=>dlg.close()),submit]);
}
export async function openProposalDecision(courseId,revision,open,refresh){
  const [diff,data]=await Promise.all([query({type:'route.diff',courseId}),query({type:'state.list',courseId})]);
  if(diff.status!=='editing'||diff.revision!==revision||!diff.proposal){notice('该提案已过期或不再待确认，请打开最新版本。',true);open();return;}
  const detail=el('div',{class:'diff'},el('p',{},`新增 ${diff.added.length} · 删除 ${diff.removed.length} · 内容改动 ${diff.changed.length}${diff.orderChanged?' · 顺序变更':''}`),...diff.added.map(n=>el('p',{},`＋ ${n.title}`)),...diff.removed.map(n=>el('p',{},`－ ${n.title}`)),...diff.changed.map(n=>{const before=diff.formal?.nodes.find(x=>x.id===n.id);return el('details',{},el('summary',{},n.title),el('p',{},`原目标：${before?.goal??''}`),el('p',{},`新目标：${n.goal}`),el('p',{},`原标准：${before?.criteria.join('；')??''}`),el('p',{},`新标准：${n.criteria.join('；')}`));}));
  decisions('比较并确认修订提案','应用后产生新的正式版本。被标记需重新验证的节点不会阻塞当前主线。',affected(diff.formal,diff.proposal,data.states),async choices=>{await command({type:'proposal.confirm',courseId,expectedVersion:diff.formal.version,expectedRevision:revision,choices,confirm:true});await refresh();notice('修订提案已应用。');},detail);
}

export function routeView(container,tab,ctx){
  let disposed=false,formal,editor,data,knownSet=[],states=[],sessions=[],progress,editing=false,selected=null,linkFrom=null,pinned=null,editingNode=null;
  let transform={x:50,y:65,z:1},positions=Object.create(null),layoutRevision=0,allLayouts={},layoutTimer,layoutSaving=Promise.resolve(),writeChain=Promise.resolve(),localHistory=[],cursor=0;
  const {courseId,target}=tab,editableTarget=target==='proposal'?'proposal':'draft';
  const header=el('header',{class:'content-head'}),stage=el('div',{class:'graph-stage',tabindex:0,'aria-label':'路线画布'}),surface=el('div',{class:'graph-surface'}),edgeLayer=svg('svg',{class:'graph-edges','aria-hidden':'true'}),nodeLayer=el('div',{class:'graph-nodes'}),footer=el('div',{class:'graph-footer'}),status=el('span',{class:'save-state',role:'status'},'读取路线…');
  const headerFold=createHeaderFold('route',collapsed=>{header.hidden=collapsed;});
  header.hidden=headerFold.isCollapsed();
  const details=el('aside',{class:'node-details',hidden:true,'aria-label':'节点详情'});
  let detailId=null,detailEditing=false,detailDraft=null;
  const marker=svg('marker',{id:`arrow-${crypto.randomUUID()}`,markerWidth:9,markerHeight:9,refX:8,refY:4.5,orient:'auto'});marker.append(svg('path',{d:'M0 0L9 4.5L0 9z'}));const defs=svg('defs');defs.append(marker);edgeLayer.append(defs);
  surface.append(edgeLayer,nodeLayer);stage.append(surface);container.append(header,headerFold.dock,el('div',{class:'graph-workspace'},stage,details),footer);
  const layoutKey=target==='legacy-draft'?'draft':target;
  function point(id){const value=positions[id];if(value&&Number.isFinite(value.x)&&Number.isFinite(value.y))return value;const i=data.nodes.findIndex(n=>n.id===id);return positions[id]={x:Math.max(0,i)*300,y:75,w:235,h:156};}
  function applyView(){surface.style.transform=`translate(${transform.x}px,${transform.y}px) scale(${transform.z})`;stage.style.backgroundSize=`${22*transform.z}px ${22*transform.z}px`;stage.style.backgroundPosition=`${transform.x}px ${transform.y}px`;}
  function scheduleLayout(){clearTimeout(layoutTimer);layoutTimer=setTimeout(persistLayout,350);}
  function fit(){if(!data?.nodes.length)return;const items=data.nodes.map(n=>point(n.id)),x=Math.min(...items.map(p=>p.x)),y=Math.min(...items.map(p=>p.y)),width=Math.max(...items.map(p=>p.x+p.w))-x,height=Math.max(...items.map(p=>p.y+p.h))-y;const z=clamp(Math.min((stage.clientWidth-72)/width,(stage.clientHeight-60)/height),.35,1);transform={x:Math.max(24,(stage.clientWidth-width*z)/2)-x*z,y:Math.max(24,(stage.clientHeight-height*z)/2)-y*z,z};applyView();}
  function persistLayout(){clearTimeout(layoutTimer);layoutTimer=null;const snapshot={positions:structuredClone(positions),transform:{...transform}};layoutSaving=layoutSaving.catch(()=>{}).then(async()=>{try{const next=await command({type:'layout.save',courseId,expectedRevision:layoutRevision,value:{...allLayouts,[layoutKey]:snapshot}});layoutRevision=next.revision;allLayouts=next.value;}catch(e){if(!disposed)notice(`布局未保存：${e.message}`,true);}});}
  function renderEdge(){
    edgeLayer.replaceChildren(defs);
    for(const e of data.edges){if(!data.nodes.some(n=>n.id===e.from)||!data.nodes.some(n=>n.id===e.to))continue;
      const a=point(e.from),b=point(e.to),x=a.x+a.w,y=a.y+a.h/2,x2=b.x,y2=b.y+b.h/2,d=Math.max(40,Math.abs(x2-x)*.45);
      edgeLayer.append(svg('path',{d:`M${x} ${y} C ${x+d} ${y} ${x2-d} ${y2} ${x2} ${y2}`,class:'graph-edge','marker-end':`url(#${marker.id})`}));
    }
  }
  function nodeMenu(n,card){
    const previous=sessions.filter(s=>s.role==='teacher'&&s.nodeId===n.id).reverse();
    const menu=el('div',{class:'node-menu','aria-label':`${n.title} 的节点菜单`});
    if(target==='formal'&&formal?.status==='frozen'){
      menu.append(el('strong',{},'节点教学'),...previous.map(s=>btn(`${s.createdAt?new Date(s.createdAt).toLocaleString('zh-CN'):'历史会话'} · ${s.status==='running'?'生成中':s.status==='closed'?'已结束':'已打开'}`,()=>ctx.openSession(s),'subtle')));
      const start=btn('开始新教学',act(()=>ctx.startTeacher(courseId,n.id)),'primary');
      const state=states.find(s=>s.nodeId===n.id);const eligible=n.id===progress?.currentNodeId||state?.status==='已完成'||state?.status==='已跳过';
      if(!eligible){start.disabled=true;start.title='尚未到达该节点';}menu.append(start);
    }
    menu.append(btn('查看详情',act(async()=>{if(!await discardDetail())return;detailId=n.id;detailEditing=false;detailDraft=null;renderDetails();})));
    menu.hidden=pinned!==n.id;card.onpointerenter=()=>{if(!pinned||pinned===n.id)menu.hidden=false;};card.onpointerleave=()=>{if(pinned!==n.id)menu.hidden=true;};return menu;
  }
  function draw(){
    if(disposed||!data)return;const numbers=numberNodes(data);nodeLayer.replaceChildren();
    for(const n of data.nodes){const p=point(n.id),state=states.find(s=>s.nodeId===n.id),current=n.id===progress?.currentNodeId;
      const card=el('article',{class:`graph-card${selected===n.id?' selected':''}${current?' current-node':''}${editingNode===n.id?' editing-node':''}`,tabindex:0,'aria-label':n.title||'未命名节点'});
      const place=()=>{Object.assign(card.style,{left:`${p.x}px`,top:`${p.y}px`,width:`${p.w}px`,minHeight:`${p.h}px`});};place();
      const grip=el('div',{class:'graph-card-head'},el('span',{class:'node-num'},numbers.get(n.id)??'·'),el('strong',{},n.title||'未命名节点'),current?badge('当前','accent'):null);
      card.append(grip);
      if(editingNode===n.id){const title=el('input',{value:n.title,'aria-label':'节点名称'}),goal=el('textarea',{value:n.goal,'aria-label':'节点目标'}),criteria=el('textarea',{value:n.criteria.join('\n'),'aria-label':'通过标准'});
        card.append(el('div',{class:'node-fields'},field('名称',title),field('目标',goal),field('通过标准（每行一项）',criteria),btn('完成编辑',()=>{n.title=title.value;n.goal=goal.value;n.criteria=criteria.value.split('\n').map(s=>s.trim()).filter(Boolean);editingNode=null;changed();},'primary')));
      }else card.append(el('p',{class:'node-goal'},n.goal||'双击编辑节点内容'),el('div',{class:'node-state'},state?badge(state.needsRevalidation?'需重新验证':state.status,state.needsRevalidation?'warn':state.status==='已完成'?'accent':''):badge('未开始'),n.criteria.length?el('span',{},`${n.criteria.length} 项标准`):null));
      if(!editing)card.append(nodeMenu(n,card));
      if(editing){card.append(el('div',{class:'graph-resize',title:'调整卡片大小','aria-hidden':'true'}));card.ondblclick=e=>{if(e.target.closest('button,input,textarea'))return;e.stopPropagation();editingNode=n.id;selected=n.id;draw();nodeLayer.querySelector('.editing-node input')?.focus();};}
      grip.onpointerdown=e=>{
        if(e.button!==0)return;e.preventDefault();e.stopPropagation();const x=e.clientX,y=e.clientY,original={x:p.x,y:p.y};let moved=false;grip.setPointerCapture(e.pointerId);
        grip.onpointermove=ev=>{if(Math.hypot(ev.clientX-x,ev.clientY-y)<4&&!moved)return;moved=true;p.x=original.x+(ev.clientX-x)/transform.z;p.y=original.y+(ev.clientY-y)/transform.z;place();renderEdge();};
        grip.onlostpointercapture=()=>{grip.onpointermove=null;if(moved){if(editing)insertOnEdge(n,p);scheduleLayout();draw();}};
      };
      const handle=card.querySelector('.graph-resize');if(handle)handle.onpointerdown=e=>{e.stopPropagation();const x=e.clientX,y=e.clientY,w=p.w,h=p.h;handle.setPointerCapture(e.pointerId);handle.onpointermove=ev=>{p.w=clamp(w+(ev.clientX-x)/transform.z,170,600);p.h=clamp(h+(ev.clientY-y)/transform.z,130,470);place();renderEdge();};handle.onlostpointercapture=()=>{handle.onpointermove=null;scheduleLayout();};};
      card.onclick=e=>{const selection=window.getSelection();if(selection&&!selection.isCollapsed&&card.contains(selection.anchorNode))return;if(!e.target.closest('button,input,textarea,.node-menu,.graph-resize'))choose(n.id);};
      card.onkeydown=e=>{if(e.target===card&&e.key==='Enter'){e.stopPropagation();choose(n.id);}};nodeLayer.append(card);
    }renderEdge();applyView();renderHead();renderDetails();
  }
  async function discardDetail(){
    const node=data?.nodes.find(n=>n.id===detailId);
    return !detailEditing||!detailDraft||JSON.stringify(detailDraft)===JSON.stringify(node)||await ctx.confirm('放弃未保存的节点修改？','节点详情中有尚未保存的修改。','放弃');
  }
  function renderDetails(){
    const node=data?.nodes.find(n=>n.id===detailId);details.hidden=!node;if(!node)return;
    const canEdit=target!=='legacy-draft'&&(target==='formal'||editor?.status==='editing');
    const controls=el('div',{class:'tool-row'},canEdit?btn(detailEditing?'切换只读模式':'切换编辑模式',act(async()=>{
      if(!await discardDetail())return;
      detailEditing=!detailEditing;detailDraft=detailEditing?structuredClone(node):null;renderDetails();
    })):null,ib('close','关闭节点详情',act(async()=>{if(await discardDetail()){detailId=null;detailDraft=null;detailEditing=false;renderDetails();}})));
    const content=el('div',{class:'node-detail-content'});
    if(detailEditing){
      const title=el('input',{value:detailDraft.title,'aria-label':'详情节点名称'}),goal=el('textarea',{value:detailDraft.goal,rows:5,'aria-label':'详情节点目标'}),criteria=el('textarea',{value:detailDraft.criteria.join('\n'),rows:7,'aria-label':'详情通过标准'});
      title.oninput=()=>detailDraft.title=title.value;goal.oninput=()=>detailDraft.goal=goal.value;criteria.oninput=()=>detailDraft.criteria=criteria.value.split('\n').map(s=>s.trim()).filter(Boolean);
      const save=btn(target==='formal'?'保存正式路线':'保存节点详情',act(async()=>{
        if(editingNode)throw new Error('请先完成画布中的卡片编辑。');
        if(!detailDraft.title.trim()||!detailDraft.goal.trim()||!detailDraft.criteria.length)throw new Error('请填写名称、目标和至少一条通过标准。');
        if(target==='formal'&&!editing){localHistory=[structuredClone(data)];cursor=0;editing=true;}
        Object.assign(node,structuredClone(detailDraft));detailEditing=false;detailDraft=null;changed();
        await writeChain;if(target==='formal')await apply();
      }),'primary');
      content.append(field('名称',title),field('目标',goal),field('通过标准（每行一项）',criteria),save);
    }else{
      content.append(el('h3',{},node.title),el('h4',{},'目标'),el('p',{},node.goal),el('h4',{},'通过标准'),node.criteria.length?el('ol',{},node.criteria.map(c=>el('li',{},c))):el('p',{class:'muted'},'尚未填写通过标准'));
      const concepts=conceptBadges(node.conceptIds,knownSet,data.concepts);if(concepts)content.append(concepts);
      if(node.referenceQuotes?.length)content.append(el('h4',{},'材料原文引用'),...node.referenceQuotes.map(q=>el('blockquote',{},q)));
    }
    details.replaceChildren(el('header',{class:'node-detail-head'},el('h2',{},'节点详情'),controls),content);
  }
  function choose(id){if(editing){if(linkFrom&&linkFrom!==id){if(!data.edges.some(e=>e.from===linkFrom&&e.to===id))data.edges.push({from:linkFrom,to:id});linkFrom=null;changed();}else{selected=id;for(const [i,card] of [...nodeLayer.children].entries())card.classList.toggle('selected',data.nodes[i]?.id===id);renderHead();}}else{pinned=pinned===id?null:id;draw();}}
  function insertOnEdge(node,p){
    if(data.edges.some(e=>e.from===node.id||e.to===node.id))return;const x=p.x+p.w/2,y=p.y+p.h/2;
    const edge=data.edges.find(e=>{const a=point(e.from),b=point(e.to);const ax=a.x+a.w,ay=a.y+a.h/2,bx=b.x,by=b.y+b.h/2,dx=bx-ax,dy=by-ay;const t=((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1);return t>0&&t<1&&Math.hypot(x-ax-t*dx,y-ay-t*dy)<58;});
    if(edge){data.edges.splice(data.edges.indexOf(edge),1,{from:edge.from,to:node.id},{from:node.id,to:edge.to});changed();}
  }
  function changed(){
    if(target==='formal'){localHistory=localHistory.slice(0,cursor+1);localHistory.push(structuredClone(data));cursor=localHistory.length-1;status.textContent='正式路线尚未保存';}
    else if(target==='legacy-draft')status.textContent='旧草案只读，请回到主教学生成新草案。';
    else{const snapshot=structuredClone(data);status.textContent='保存中…';writeChain=writeChain.catch(()=>{}).then(async()=>{try{editor=await command({type:'editor.save',courseId,target:editableTarget,expectedRevision:editor?.revision??0,canvas:snapshot});if(!disposed){status.textContent='草案已保存';renderHead();}}catch(e){if(!disposed){status.textContent='草案未保存';notice(e.message,true);}}});}
    draw();
  }
  async function undo(direction){
    if(!editing)return;
    if(target==='formal'){const next=cursor+direction;if(next<0||next>=localHistory.length)return;cursor=next;data=structuredClone(localHistory[cursor]);}
    else{await writeChain;editor=await command({type:'editor.move',courseId,target:editableTarget,expectedRevision:editor.revision,direction});data=structuredClone(editor.history[editor.cursor]);status.textContent='草案已保存';}
    editingNode=null;draw();
  }
  function removeSelected(){if(!selected)return;removeNode(data,selected);selected=null;editingNode=null;linkFrom=null;changed();}
  function editMeta(){const title=el('input',{value:data.title}),goal=el('textarea',{value:data.goal}),depth=el('input',{value:data.depth});const dlg=modal('路线信息',el('div',{class:'form-stack'},field('路线名称',title),field('目标',goal),field('学习深度',depth)),[btn('完成',()=>{Object.assign(data,{title:title.value,goal:goal.value,depth:depth.value});dlg.close();changed();},'primary')]);}
  async function apply(){
    if(editingNode)throw new Error('请先完成卡片编辑。');await writeChain;
    if(target==='formal'){
      decisions('保存正式路线？','保存后形成新的正式版本；旧会话仍保留原版本。位置变化按已确认的主线规则处理。',affected(formal,data,states),async choices=>{formal=await command({type:'route.save-formal',courseId,expectedVersion:formal.version,canvas:data,choices});editing=false;status.textContent='正式路线已保存';await ctx.refresh();await load(true);notice('正式路线已保存。');});
    }else if(target==='proposal'){await openProposalDecision(courseId,editor?.revision,()=>{},async()=>{await ctx.refresh();await load(true);});}
    else if(await ctx.confirm('确认学习路线？','只有确认后路线才成为正式版本。未完成的单链会被拒绝。','确认路线')){
      await command({type:'route.confirm',courseId,expectedRevision:editor?.revision??formal?.revision,confirm:true});await ctx.refresh();await load(true);notice('路线已确认，可从正式路线开始节点教学。');
    }
  }
  async function skipCurrent(){
    const node=data.nodes.find(n=>n.id===progress?.currentNodeId),state=states.find(s=>s.nodeId===node?.id);if(!node||!state)return;
    if(!await ctx.confirm('跳过当前节点？',`明确跳过「${node.title}」后可以推进主线。跳过不表示已完成学习。`,'确认跳过'))return;
    await command({type:'node.skip',courseId,nodeId:node.id,expectedRevision:state.revision,confirm:true});await ctx.refresh();await load(true);notice('已记录为已跳过，未标记为已完成。');
  }
  function renderHead(){
    if(disposed||!data)return;
    const canEdit=target!=='legacy-draft'&&(target!=='formal'||formal?.status==='frozen')&&(target==='formal'||editor?.status!=='applied'&&editor?.status!=='rejected');
    const undoIndex=target==='formal'?cursor:editor?.cursor??0,total=target==='formal'?localHistory.length:editor?.history.length??0;
    const toggleEdit=()=>{if(editing&&target==='formal'&&cursor>0){void ctx.confirm('放弃未保存修改？','正式路线不会改变。','放弃').then(ok=>{if(ok){editing=false;void load(true);}});return;}editing=!editing;editingNode=null;pinned=null;localHistory=[structuredClone(data)];cursor=0;draw();};
    const showSkip=!editing&&target==='formal'&&progress?.currentNodeId;
    const showApply=target==='formal'?editing:target==='legacy-draft'?formal?.status==='draft':editor?.status==='editing';
    const applyLabel=target==='formal'?'保存正式路线':target==='proposal'?'比较并确认提案':'确认学习路线';
    header.replaceChildren(el('div',{},el('p',{class:'eyebrow'},ctx.name??'教学'),el('h2',{},targets[target]),el('p',{class:'muted small'},data.title||'未命名路线')),el('div',{class:'tool-row'},target==='formal'&&formal?badge(`v${formal.version}`):editor?badge(editorStatus[editor.status]):null,
      canEdit?ib('edit',editing?'退出编辑':'编辑路线',toggleEdit,{'aria-pressed':editing?'true':'false'}):null,
      showSkip?ib('right','明确跳过当前主线节点',act(skipCurrent)):null,
      editing?ib('file','编辑路线信息',editMeta):null,editing?ib('link',linkFrom?'选择连线的目标卡片':'从选中节点建立连线',()=>{if(selected){linkFrom=selected;notice('点击目标节点完成连线。');}},{disabled:!selected}):null,
      editing?ib('trash','删除选中节点',removeSelected,{disabled:!selected}):null,editing?ib('undo','撤销（Ctrl+Z）',act(()=>undo(-1)),{disabled:undoIndex<1}):null,editing?ib('redo','重做（Ctrl+Shift+Z）',act(()=>undo(1)),{disabled:undoIndex>=total-1}):null,
      showApply?ib('check',applyLabel,act(apply),{class:'icon-button emphasized'}):null,
      headerFold.collapseBtn()));
    headerFold.refresh(()=>[
      canEdit?{icon:'edit',label:editing?'退出编辑':'编辑路线',pressed:editing,active:editing,onclick:toggleEdit}:null,
      showSkip?{icon:'right',label:'明确跳过当前主线节点',onclick:act(skipCurrent)}:null,
      editing?{icon:'file',label:'编辑路线信息',onclick:editMeta}:null,
      editing?{icon:'link',label:linkFrom?'选择连线的目标卡片':'从选中节点建立连线',disabled:!selected,onclick:()=>{if(selected){linkFrom=selected;notice('点击目标节点完成连线。');}}}:null,
      editing?{icon:'trash',label:'删除选中节点',disabled:!selected,onclick:removeSelected}:null,
      editing?{icon:'undo',label:'撤销（Ctrl+Z）',disabled:undoIndex<1,onclick:act(()=>undo(-1))}:null,
      editing?{icon:'redo',label:'重做（Ctrl+Shift+Z）',disabled:undoIndex>=total-1,onclick:act(()=>undo(1))}:null,
      showApply?{icon:'check',label:applyLabel,emphasized:true,onclick:act(apply)}:null,
    ]);
    footer.replaceChildren(status,el('span',{class:'graph-hint'},editing?'双击空白新增 · 双击卡片编辑':'拖动空白平移 · 滚轮缩放'),el('div',{class:'tool-row'},ib('minus','缩小画布',()=>zoom(-.15)),el('span',{class:'zoom'},`${Math.round(transform.z*100)}%`),ib('plus','放大画布',()=>zoom(.15)),ib('focus','适应画布视口',()=>{fit();renderHead();scheduleLayout();})));
  }
  function zoom(delta,x=stage.clientWidth/2,y=stage.clientHeight/2){const next=clamp(transform.z+delta,.35,2.2),ratio=next/transform.z;transform={x:x-(x-transform.x)*ratio,y:y-(y-transform.y)*ratio,z:next};applyView();renderHead();scheduleLayout();}
  stage.onwheel=e=>{if(!data||e.target.closest('textarea,input,.node-menu'))return;e.preventDefault();const r=stage.getBoundingClientRect();zoom(e.deltaY>0?-.08:.08,e.clientX-r.left,e.clientY-r.top);};
  stage.onpointerdown=e=>{if(!data||e.target.closest('.graph-card')||e.button!==0)return;e.preventDefault();let x=e.clientX,y=e.clientY;stage.setPointerCapture(e.pointerId);stage.onpointermove=ev=>{transform.x+=ev.clientX-x;transform.y+=ev.clientY-y;x=ev.clientX;y=ev.clientY;applyView();};stage.onlostpointercapture=()=>{stage.onpointermove=null;scheduleLayout();};};
  stage.onclick=e=>{if(!e.target.closest('.graph-card')&&pinned){pinned=null;draw();}};
  stage.ondblclick=e=>{if(!editing||e.target.closest('.graph-card'))return;if(data.nodes.length>=30){notice('路线最多 30 个节点。',true);return;}const r=stage.getBoundingClientRect(),id=`node-${crypto.randomUUID()}`;data.nodes.push({id,title:'',goal:'',criteria:[]});positions[id]={x:(e.clientX-r.left-transform.x)/transform.z,y:(e.clientY-r.top-transform.y)/transform.z,w:235,h:156};selected=id;editingNode=id;changed();scheduleLayout();nodeLayer.querySelector('.editing-node input')?.focus();};
  stage.onkeydown=e=>{if(e.target.closest('input,textarea,select'))return;if(e.key==='Escape'){pinned=null;linkFrom=null;draw();}if(editing&&e.key==='Delete'){e.preventDefault();removeSelected();}if(editing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();void act(undo)(e.shiftKey?1:-1);}};
  async function load(preserveLayout=false){
    const settled=await Promise.allSettled([query({type:'route.get',courseId}),query({type:'editor.get',courseId,target:editableTarget}),query({type:'state.list',courseId}),query({type:'session.list',courseId}),query({type:'progress.get',courseId}),query({type:'layout.get',courseId})]);if(disposed)return;
    const [r,e,s,ss,p,l]=settled.map(x=>x.value);formal=r?.route;knownSet=r?.knownSet??[];editor=e;states=s?.states??[];sessions=ss?.sessions??[];progress=p?.progress;
    if(!preserveLayout&&l){layoutRevision=l.revision;allLayouts=l.value;const saved=allLayouts[layoutKey];if(saved){positions=Object.assign(Object.create(null),saved.positions);if(Number.isFinite(saved.transform?.z))transform={x:saved.transform.x,y:saved.transform.y,z:clamp(saved.transform.z,.35,2.2)};}}
    if(target==='formal'||target==='legacy-draft')data=formal?fromRoute(formal):null;else data=editor?structuredClone(editor.history[editor.cursor]):null;
    if(!data){header.replaceChildren(el('h2',{},targets[target]),headerFold.collapseBtn());headerFold.refresh(()=>[]);stage.replaceChildren(el('div',{class:'graph-empty'},icon('graph',35),el('h3',{},'还没有这份路线'),el('p',{},'在主教学对话中澄清目标，由主教学生成草案。')));return;}
    if(!preserveLayout&&!allLayouts[layoutKey])fit();
    status.textContent=target==='formal'?'正式版本 · 布局独立保存':editorStatus[editor?.status]??'待确认';draw();
  }
  void load().catch(e=>notice(e.message,true));
  return()=>{disposed=true;headerFold.dispose();if(layoutTimer)persistLayout();};
}
