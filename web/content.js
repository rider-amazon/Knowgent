import { marked } from '/vendor/marked.js';
import katex from '/vendor/katex.js';
import { el,ib,notice,act } from './dom.js';

function math(source,display=false){
  const container=el(display?'div':'span',{class:display?'display-math':'inline-math'});
  try{const parsed=new DOMParser().parseFromString(katex.renderToString(source,{displayMode:display,output:'mathml',trust:false,throwOnError:true,maxSize:10,maxExpand:100}),'text/html');const node=parsed.querySelector('math');if(node)container.append(document.importNode(node,true));else container.textContent=source;}catch{container.textContent=source;}
  return container;
}
function splitMath(text){
  const nodes=[];let last=0;
  for(const m of text.matchAll(/\$\$([^$]+)\$\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)|(?<!\\)\$([^$\n]+)\$/g)){
    nodes.push(text.slice(last,m.index),math(m[1]??m[2]??m[3]??m[4],!!(m[1]||m[2])));last=m.index+m[0].length;
  }nodes.push(text.slice(last));return nodes;
}
function codeBlock(text,lang){return el('div',{class:'code-wrap'},el('div',{class:'code-toolbar'},el('span',{},lang||'代码'),ib('copy','复制代码',act(async()=>{await navigator.clipboard.writeText(text);notice('已复制代码');}))),el('pre',{},el('code',{},text)));}
function token(t){
  const children=()=>t.tokens?.map(token)??splitMath(t.text??'');
  switch(t.type){
    case 'space':return '';
    case 'text':return children();
    case 'paragraph':return el('p',{},children());
    case 'heading':return el(`h${Math.min(6,t.depth+1)}`,{},children());
    case 'strong':return el('strong',{},children());
    case 'em':return el('em',{},children());
    case 'del':return el('del',{},children());
    case 'br':return el('br');
    case 'hr':return el('hr');
    case 'codespan':return el('code',{},t.text);
    case 'code':return codeBlock(t.text,t.lang);
    case 'blockquote':return el('blockquote',{},children());
    case 'list':return el(t.ordered?'ol':'ul',{start:t.ordered?t.start:undefined},t.items.map(item=>el('li',{},item.task?`${item.checked?'☑':'☐'} `:'',item.tokens.map(token))));
    case 'table':return el('div',{class:'table-wrap'},el('table',{},el('thead',{},el('tr',{},t.header.map(c=>el('th',{},c.tokens.map(token))))),el('tbody',{},t.rows.map(row=>el('tr',{},row.map(c=>el('td',{},c.tokens.map(token))))))));
    case 'link':return el('span',{class:'reference',title:t.href},children());
    case 'image':return `[图片：${t.text??''}]`;
    case 'html':return t.raw??t.text??'';
    default:return t.text??t.raw??'';
  }
}
export function stripEval(text='',streaming=false){
  if(streaming&&text&&'<eval>'.startsWith(text))return '';
  if(!text.startsWith('<eval>'))return text;
  const close=text.indexOf('</eval>'),newline=text.indexOf('\n');
  return close>=0&&(newline<0||close<newline)?text.slice(close+7).replace(/^\r?\n/,''):newline<0?'':text.slice(newline+1);
}
const conceptStatus={unseen:'未学',solid:'稳固',fragile:'脆弱',regressed:'回退',skipped:'跳过'};
export function conceptBadges(ids,knownSet=[],definitions=[]){
  const pills=(ids??[]).flatMap(id=>{
    const item=knownSet.find(c=>c.conceptId===id),definition=definitions.find(c=>c.id===id);
    if(!item&&!definition)return [];
    const status=Object.hasOwn(conceptStatus,item?.status)?item.status:'unseen';
    return [el('span',{class:'concept-pill concept-'+status,title:item?.scopeNote??definition?.scopeNote??''},el('span',{},item?.name??definition.name),el('span',{class:'concept-status'},conceptStatus[status]))];
  });
  return pills.length?el('div',{class:'concept-strip','aria-label':'本节核心概念'},pills):null;
}
export function markdown(text){
  const result=el('div',{class:'markdown'});try{for(const t of marked.lexer(text??''))result.append(...[token(t)].flat(Infinity));}catch{result.textContent=text??'';}return result;
}
export function bytes(base64){return Uint8Array.from(atob(base64),c=>c.charCodeAt(0));}
export async function pdfPreview(data,container,signal){
  const pdf=await import('/vendor/pdf.mjs');if(signal.aborted)return;
  pdf.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const loading=pdf.getDocument({data,isEvalSupported:false,enableXfa:false,useWasm:false,stopAtErrors:true});
  signal.addEventListener('abort',()=>void loading.destroy().catch(()=>{}),{once:true});
  const doc=await loading.promise;let number=1,busy=false;
  const pageArea=el('div',{class:'pdf-page'}), label=el('span');
  const prior=ib('left','上一页',act(()=>render(number-1))),next=ib('right','下一页',act(()=>render(number+1)));
  container.replaceChildren(el('div',{class:'pdf-nav'},prior,label,next),pageArea);
  async function render(pageNo){
    if(busy||signal.aborted||pageNo<1||pageNo>doc.numPages)return;busy=true;prior.disabled=next.disabled=true;
    try{const page=await doc.getPage(pageNo),viewport=page.getViewport({scale:Math.min(1.5,1100/page.getViewport({scale:1}).width)});const canvas=el('canvas',{width:Math.ceil(viewport.width),height:Math.ceil(viewport.height),'aria-label':`PDF 第 ${pageNo} 页`});
      await page.render({canvas,viewport}).promise;if(!signal.aborted){number=pageNo;label.textContent=`${number} / ${doc.numPages}`;pageArea.replaceChildren(canvas);}
    }finally{busy=false;prior.disabled=number<=1;next.disabled=number>=doc.numPages;}
  }await render(1);
}
