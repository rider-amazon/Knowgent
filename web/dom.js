import { brandLogo } from './brand.js';

export function el(tag, props={}, ...children) {
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(props)) {
    if(value==null||value===false)continue;
    if(key.startsWith('on'))node.addEventListener(key.slice(2),value);
    else if(key==='class')node.className=value;
    else if(['value','checked','disabled','selected'].includes(key))node[key]=value;
    else node.setAttribute(key,value===true?'':String(value));
  }
  for(const child of children.flat(Infinity))if(child!=null&&child!==false)node.append(child);
  return node;
}
const richIcons={
  chat:'<path d="M3 9.5A7 7 0 1 1 8 16.2L4 19L5.3 14.8A7 7 0 0 1 3 9.5Z"/><path d="M18 9A6 6 0 0 1 19 19.4L20.6 21.4L16.8 20.2A6 6 0 0 1 12.8 18.5"/><circle cx="10" cy="9.5" r="1.9" fill="currentColor" stroke="none"/>',
  graph:'<path d="M5 16.5C5 12.5 8.3 12 9 12M14 12C17.8 12 19 10 19 7.5M11.5 9.5C11.5 6 9 5 7.5 5"/><rect x="2.5" y="16.5" width="5" height="5" rx="1"/><rect x="9" y="9.5" width="5" height="5" rx="1"/><rect x="2.5" y="2.5" width="5" height="5" rx="1"/><rect x="16.5" y="2.5" width="5" height="5" rx="1" fill="currentColor"/>',
  knownset:'<path d="M8.2 6.1L12 12L17.2 8.9M12 12L5.9 15.4M12 12L15.2 17.6"/><circle cx="7" cy="4.3" r="2.1"/><circle cx="19" cy="7.8" r="2.1"/><circle cx="4" cy="16.4" r="2.1"/><circle cx="16.3" cy="19.4" r="2.1"/><circle cx="12" cy="12" r="2.65" fill="currentColor" stroke="none"/>',
  branch:'<path d="M5 4V20M5 12H10A6 6 0 0 0 16 6"/><circle cx="5" cy="4" r="1.8" fill="currentColor" stroke="none"/><circle cx="5" cy="20" r="1.8" fill="currentColor" stroke="none"/><circle cx="16" cy="3.7" r="2.3"/>',
  clip:'<path d="M9 15.5L15.5 9A2.4 2.4 0 0 1 19 12.3L11 20.3A4.4 4.4 0 0 1 4.8 14.1L14.2 4.7A3.1 3.1 0 0 1 18.6 9.1L10.8 16.9A1.35 1.35 0 0 1 8.9 15Z"/>',
  file:'<path d="M6 3H14L19 8V19.5Q19 21 17.5 21H6Q4.5 21 4.5 19.5V4.5Q4.5 3 6 3Z"/><path d="M14 3V8H19M8.5 12H15M8.5 16H13"/><path d="M14 3V8H19Z" fill="currentColor" fill-opacity=".12" stroke="none"/>',
  files:'<path d="M3 10V5.5Q3 4 4.5 4H9L12 7H19.5Q21 7 21 8.5V18.5Q21 20 19.5 20H4.5Q3 20 3 18.5V10Z"/><path d="M3 10H21"/><path d="M3 10V18.5Q3 20 4.5 20H19.5Q21 20 21 18.5V10Z" fill="currentColor" fill-opacity=".12" stroke="none"/>',
  finish:'<path d="M13.5 3H6Q4.5 3 4.5 4.5V19.5Q4.5 21 6 21H15.5Q17 21 17 20M13.5 3V7.5H18L13.5 3ZM18 7.5V10M8 8H10M8 12H12"/><circle cx="17.5" cy="15.5" r="4.5"/><path d="M15.4 15.5L16.9 17L19.7 14"/>',
  link:'<path d="M10 14L14 10"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.7"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.7" fill="currentColor" fill-opacity=".12"/><circle cx="12" cy="12" r="1.65" fill="currentColor" stroke="none"/>',
  pin:'<g transform="rotate(32 12 12)"><path d="M8.5 3H15.5V5L14 6V10L17 13V15H7V13L10 10V6L8.5 5Z" fill="currentColor" fill-opacity=".12"/><path d="M12 15V22"/></g>',
  plan:'<path d="M8 4H5.5Q4 4 4 5.5V19.5Q4 21 5.5 21H18.5Q20 21 20 19.5V5.5Q20 4 18.5 4H16"/><rect x="8" y="2.5" width="8" height="4" rx="1.3" fill="currentColor" fill-opacity=".12"/><path d="M8 11H10M13 11H16M8 16H10M13 16H16"/>',
  gear:'<path d="M10.033 4.659L10.449 2.729L13.551 2.729L13.967 4.659L15.8 5.418L17.459 4.347L19.653 6.541L18.582 8.2L19.341 10.033L21.271 10.449L21.271 13.551L19.341 13.967L18.582 15.8L19.653 17.459L17.459 19.653L15.8 18.582L13.967 19.341L13.551 21.271L10.449 21.271L10.033 19.341L8.2 18.582L6.541 19.653L4.347 17.459L5.418 15.8L4.659 13.967L2.729 13.551L2.729 10.449L4.659 10.033L5.418 8.2L4.347 6.541L6.541 4.347L8.2 5.418Z"/><circle cx="12" cy="12" r="3.4"/>',
};
const paths={
  plus:'M12 5v14M5 12h14',
  close:'m6 6 12 12M18 6 6 18', more:'M5 12h1m5 0h1m5 0h1', down:'m6 9 6 6 6-6', chevronUp:'m18 15-6-6-6 6', right:'m9 6 6 6-6 6', up:'m6 12 6-6 6 6m-6-6v13',
  expandBar:'M4 5h16M7 11l5 5 5-5M4 19h16',
  popout:'M14 4h6v6M10 14 20 4M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5',
  dockIn:'M4 14h6v6M3 21l7-7M20 10h-6V4M21 3l-7 7',
  panel:'M3 4h18v16H3z M15 4v16', left:'M3 4h18v16H3z M9 4v16',
  stop:'M6 6h12v12H6z',
  check:'m5 12 4 4L19 6',
  edit:'m4 16-1 5 5-1L20 8l-4-4z M13 7l4 4', trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  undo:'m9 5-5 5 5 5m-5-5h10a5 5 0 0 1 5 5v4', redo:'m15 5 5 5-5 5m5-5H10a5 5 0 0 0-5 5v4',
  play:'m7 4 13 8-13 8z', retry:'M19 9A8 8 0 1 0 20 15m-1-11v5h-5',
  copy:'M8 8h12v12H8z M16 4H4v12',
  minus:'M5 12h14', focus:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5', restore:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  sun:'M12 3v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  moon:'M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.8 6.8 0 0 0 11 11z',
  lock:'M7 11V8a5 5 0 0 1 10 0v3M5 11h14a1 1 0 0 1 1 1v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a1 1 0 0 1 1-1z',
  shield:'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z',
  shieldAlert:'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z M12 8.5v4 M12 15.5h.01',
  globe:'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
  search:'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M21 21l-4.35-4.35',
  compact:'m8 5 4 4 4-4M8 19l4-4 4 4',
};
export function icon(name,size=18){
  if(name==='logo')return brandLogo(size);
  const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg');
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor','stroke-width':1.75,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
  if(Object.hasOwn(richIcons,name)){svg.innerHTML=richIcons[name];return svg;}
  if(name==='left'||name==='panel'){
    const fill=document.createElementNS(ns,'rect');
    for(const [k,v] of Object.entries({class:'panel-fill',x:name==='left'?3:15,y:4,width:6,height:16,fill:'currentColor',stroke:'none',opacity:0}))fill.setAttribute(k,v);
    svg.append(fill);
  }
  const path=document.createElementNS(ns,'path');path.setAttribute('d',paths[name]??paths.close);svg.append(path);return svg;
}
export function ib(name,label,onclick,props={}){return el('button',{type:'button',class:'icon-button',title:label,'aria-label':label,onclick,...props},icon(name));}
export const btn=(text,onclick,kind='')=>el('button',{type:'button',class:`button ${kind}`,onclick},text);
export const badge=(text,kind='')=>el('span',{class:`badge ${kind}`},text);
export const field=(label,input)=>el('label',{class:'field'},el('span',{},label),input);
const dialog=()=>document.querySelector('#dialog');
export function modal(title,body,actions=[],onClose){
  const previous=dialog();if(previous.open)previous.close();
  const dlg=el('dialog',{id:'dialog','aria-label':title});previous.replaceWith(dlg);
  dlg.replaceChildren(el('header',{class:'modal-head'},el('h2',{},title),ib('close','关闭对话框',()=>dlg.close())),el('div',{class:'modal-body'},body),el('footer',{class:'modal-actions'},actions));
  dlg.onclose=onClose??null;dlg.showModal();return dlg;
}
export function confirmAction(title,message,action='确认',kind='primary'){
  return new Promise(resolve=>{
    let ok=false;
    const dlg=el('dialog',{class:'confirm-dialog','aria-label':title});
    dlg.replaceChildren(
      el('header',{class:'modal-head'},el('h2',{},title),ib('close','关闭对话框',()=>dlg.close())),
      el('div',{class:'modal-body'},el('p',{},message)),
      el('footer',{class:'modal-actions'},btn('取消',()=>dlg.close()),btn(action,()=>{ok=true;dlg.close();},kind))
    );
    dlg.onclose=()=>{dlg.remove();resolve(ok);};
    document.body.append(dlg);
    dlg.showModal();
  });
}
let timer;
export function notice(text,error=false){
  const n=document.querySelector('#notice');
  n.textContent=text;
  n.className=error?'show error':'show';
  if(typeof n.showPopover==='function'){try{n.hidePopover();}catch{}try{n.showPopover();}catch{}}
  clearTimeout(timer);
  timer=setTimeout(()=>{
    n.className='';
    if(typeof n.hidePopover==='function'){try{n.hidePopover();}catch{}}
  },5200);
}
export function act(fn){return async(...args)=>{try{return await fn(...args);}catch(error){notice(error.message,true);}};}

let dismissContextMenu;
export function contextMenu(anchor,event,items){
  event.preventDefault();dismissContextMenu?.();
  const menu=el('div',{class:'context-menu',role:'menu','aria-label':'对话操作'});
  const controls=items.map(item=>el('button',{type:'button',role:'menuitem',class:`context-menu-item${item.danger?' danger':''}`,onclick:()=>{close();void act(item.action)();}},icon(item.icon,17),el('span',{},item.label)));
  menu.append(...controls);document.body.append(menu);
  const rect=anchor.getBoundingClientRect(),keyboard=event.type==='keydown',x=keyboard?rect.left:event.clientX,y=keyboard?rect.bottom:event.clientY;
  menu.style.left=`${Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))}px`;
  menu.style.top=`${Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))}px`;
  function close(){menu.remove();document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',key,true);window.removeEventListener('resize',close);document.removeEventListener('scroll',scroll,true);dismissContextMenu=undefined;if(anchor.isConnected)anchor.focus();}
  function outside(e){if(!menu.contains(e.target))close();}
  function scroll(e){if(!menu.contains(e.target))close();}
  function key(e){
    if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();close();return;}
    const index=controls.indexOf(document.activeElement);
    const next=e.key==='ArrowDown'?(index+1)%controls.length:e.key==='ArrowUp'?(index+controls.length-1)%controls.length:e.key==='Home'?0:e.key==='End'?controls.length-1:null;
    if(next!==null){e.preventDefault();controls[next].focus();}
  }
  document.addEventListener('pointerdown',outside,true);document.addEventListener('keydown',key,true);window.addEventListener('resize',close);document.addEventListener('scroll',scroll,true);dismissContextMenu=close;controls[0]?.focus();
}

const headerCollapseKey='knowgent-header-collapse-v1';
function readHeaderCollapsed(){try{return JSON.parse(localStorage.getItem(headerCollapseKey))??{};}catch{return {};}}
function writeHeaderCollapsed(next){try{localStorage.setItem(headerCollapseKey,JSON.stringify(next));}catch{}}
export function isHeaderCollapsed(scope){return Boolean(readHeaderCollapsed()[scope]);}
export function setHeaderCollapsed(scope,collapsed){const all=readHeaderCollapsed();all[scope]=Boolean(collapsed);writeHeaderCollapsed(all);}

export function createHeaderFold(scope,onChange){
  let collapsed=isHeaderCollapsed(scope),menuOpen=false,itemsBuilder=()=>[];
  const stack=el('div',{class:'header-float-stack',hidden:true,role:'toolbar','aria-label':'快捷操作'});
  const toggleBtn=el('button',{
    type:'button',class:'icon-button header-float-trigger',
    title:'展开快捷操作','aria-label':'展开快捷操作','aria-expanded':'false',
    onclick:e=>{e.stopPropagation();setMenu(!menuOpen);}
  },icon('down',16));
  const dock=el('div',{class:'header-float-dock',hidden:!collapsed},toggleBtn,stack);

  const outside=e=>{if(menuOpen&&!dock.contains(e.target))setMenu(false);};
  const onKey=e=>{if(menuOpen&&e.key==='Escape'){e.stopPropagation();setMenu(false);toggleBtn.focus();}};
  document.addEventListener('pointerdown',outside,true);
  document.addEventListener('keydown',onKey,true);

  function renderStack(){
    const raw=itemsBuilder().filter(Boolean);
    const nodes=raw.map(item=>{
      if(item instanceof HTMLElement){
        item.addEventListener('click',()=>setMenu(false));
        return item;
      }
      const cls=`icon-button header-float-btn${item.emphasized?' emphasized':''}${item.active?' active':''}`;
      return el('button',{
        type:'button',class:cls,title:item.label,'aria-label':item.label,
        disabled:Boolean(item.disabled),
        ...(item.pressed!==undefined?{'aria-pressed':String(item.pressed)}:{}),
        onclick:e=>{e.stopPropagation();setMenu(false);item.onclick?.(e);}
      },item.node??icon(item.icon,16));
    });
    const expandAll=el('button',{
      type:'button',class:'icon-button header-float-btn header-float-expand',
      title:'展开完整顶栏','aria-label':'展开完整顶栏',
      onclick:e=>{e.stopPropagation();setCollapsed(false);}
    },icon('expandBar',16));
    stack.replaceChildren(...nodes,nodes.length?el('div',{class:'header-float-sep','aria-hidden':'true'}):null,expandAll);
  }
  function setMenu(open){
    menuOpen=Boolean(open)&&collapsed;
    if(menuOpen)renderStack();
    stack.hidden=!menuOpen;
    dock.classList.toggle('open',menuOpen);
    toggleBtn.setAttribute('aria-expanded',String(menuOpen));
    toggleBtn.title=menuOpen?'收起快捷操作':'展开快捷操作';
  }
  function setCollapsed(next,silent=false){
    collapsed=Boolean(next);
    if(!silent)setHeaderCollapsed(scope,collapsed);
    if(!collapsed)setMenu(false);
    dock.hidden=!collapsed;
    if(!silent)onChange?.(collapsed);
  }
  const collapseBtn=()=>el('button',{
    type:'button',class:'icon-button header-collapse-btn',
    title:'收起顶栏','aria-label':'收起顶栏',
    onclick:e=>{e.stopPropagation();setCollapsed(true);}
  },icon('chevronUp',16));
  const refresh=builder=>{
    if(builder)itemsBuilder=builder;
    if(menuOpen)renderStack();
  };
  const dispose=()=>{
    document.removeEventListener('pointerdown',outside,true);
    document.removeEventListener('keydown',onKey,true);
  };
  return {dock,collapseBtn,refresh,setCollapsed,sync:next=>setCollapsed(next,true),isCollapsed:()=>collapsed,dispose};
}
