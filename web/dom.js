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
const paths={
  pin:'m9 3 6 0-1 6 4 4v2H6v-2l4-4z M12 15v7',
  plus:'M12 5v14M5 12h14', chat:'M4 4h16v12H9l-5 4z M8 8h8m-8 4h5',
  files:'M3 6h7l2 2h9v11H3z', graph:'M5 6h4v4H5zm10 8h4v4h-4z M9 8h4v8h2',
  knownset:'M6 12a2 2 0 1 0 0 .01M18 6a2 2 0 1 0 0 .01M18 18a2 2 0 1 0 0 .01M12 12a2 2 0 1 0 0 .01M8 12h2M13.8 10.8l2.5-3.4M13.8 13.2l2.5 3.4',
  gear:'M9 3h6l1 3 3 1 2 4-2 3v3l-4 3-3-1-3 1-4-3v-3l-2-3 2-4 3-1z M15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  close:'m6 6 12 12M18 6 6 18', more:'M5 12h1m5 0h1m5 0h1', down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6', up:'m6 12 6-6 6 6m-6-6v13',
  panel:'M3 4h18v16H3z M15 4v16', left:'M3 4h18v16H3z M9 4v16',
  branch:'M4 4h16v12H9l-5 4z M12 7v6m-3-3h6', stop:'M6 6h12v12H6z',
  check:'m5 12 4 4L19 6', finish:'M5 3h11l3 3v15H5z m3 10 3 3 5-5',
  edit:'m4 16-1 5 5-1L20 8l-4-4z M13 7l4 4', trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  undo:'m9 5-5 5 5 5m-5-5h10a5 5 0 0 1 5 5v4', redo:'m15 5 5 5-5 5m5-5H10a5 5 0 0 0-5 5v4',
  clip:'m8 13 7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9m-7 11 8-8',
  play:'m7 4 13 8-13 8z', retry:'M19 9A8 8 0 1 0 20 15m-1-11v5h-5',
  copy:'M8 8h12v12H8z M16 4H4v12', file:'M5 3h10l4 4v14H5z M14 3v5h5', plan:'M5 4h14v16H5z M9 9h6M9 13h6M9 17h4',
  minus:'M5 12h14', focus:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5', restore:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5', link:'M10 7l2-2a4 4 0 1 1 6 6l-3 3m-1 3-2 2a4 4 0 1 1-6-6l3-3m-1 6 8-8',
  sun:'M12 3v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4m11.4-11.4 1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  moon:'M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a6.8 6.8 0 0 0 11 11z',
};
export function icon(name,size=18){
  if(name==='logo')return brandLogo(size);
  const ns='http://www.w3.org/2000/svg', svg=document.createElementNS(ns,'svg');
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor','stroke-width':1.65,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
  if(name==='left'||name==='panel'){
    const fill=document.createElementNS(ns,'rect');
    for(const [k,v] of Object.entries({class:'panel-fill',x:name==='left'?3:15,y:4,width:6,height:16,fill:'currentColor',stroke:'none',opacity:0}))fill.setAttribute(k,v);
    svg.append(fill);
  }
  const path=document.createElementNS(ns,'path');path.setAttribute('d',paths[name]??paths.file);svg.append(path);return svg;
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
  return new Promise(resolve=>{let ok=false;const dlg=modal(title,el('p',{},message),[btn('取消',()=>dlg.close()),btn(action,()=>{ok=true;dlg.close();},kind)],()=>resolve(ok));});
}
let timer;
export function notice(text,error=false){const n=document.querySelector('#notice');n.textContent=text;n.className=error?'show error':'show';clearTimeout(timer);timer=setTimeout(()=>{n.className='';},5200);}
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
