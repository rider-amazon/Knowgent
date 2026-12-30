import { marked } from '/vendor/marked.js';
import katex from '/vendor/katex.js';
import { el,ib,icon,notice,act } from './dom.js';

function safeHttpUrl(raw){
  if(typeof raw!=='string')return null;
  try{const u=new URL(raw.trim());return u.protocol==='http:'||u.protocol==='https:'?u.href:null;}catch{return null;}
}

const MATH_CACHE_LIMIT=500;
const mathNodeCache=new Map();
let mathTemplate=null;
function cachedMathNode(raw,display){
  const key=`${display?'D':'I'}:${raw}`;
  const hit=mathNodeCache.get(key);
  if(hit)return hit.cloneNode(true);
  const html=katex.renderToString(raw,{displayMode:display,output:'html',trust:false,throwOnError:false,strict:'ignore',maxSize:20,maxExpand:300});
  mathTemplate??=document.createElement('template');
  mathTemplate.innerHTML=html;
  const node=mathTemplate.content.firstElementChild;
  if(!node)return null;
  if(mathNodeCache.size>=MATH_CACHE_LIMIT){
    const oldest=mathNodeCache.keys().next().value;
    if(oldest!==undefined)mathNodeCache.delete(oldest);
  }
  mathNodeCache.set(key,node);
  return node.cloneNode(true);
}
function math(source,display=false){
  const raw=(source??'').trim();
  const container=el(display?'div':'span',{class:display?'display-math':'inline-math',title:'双击复制 LaTeX 源码',ondblclick:()=>{if(!raw)return;void navigator.clipboard.writeText(raw).then(()=>notice('已复制 LaTeX 源码')).catch(()=>{});}});
  try{
    const node=cachedMathNode(raw,display);
    if(node)container.append(node);
    else container.textContent=raw;
  }catch{container.textContent=raw;}
  return container;
}
function extractMath(input){
  const formulas=[];
  const put=(source,display)=>{const idx=formulas.push({source,display})-1;return `@@KGMATH${idx}@@`;};
  let out='',i=0,len=input.length;
  while(i<len){
    const ch=input[i];
    if((ch==='`'||ch==='~')&&input.slice(i,i+3)===ch.repeat(3)&&(i===0||input[i-1]==='\n')){
      const fence=ch.repeat(3);
      const end=input.indexOf(`\n${fence}`,i+3);
      if(end!==-1){const closeEnd=input.indexOf('\n',end+4);const next=closeEnd===-1?len:closeEnd+1;out+=input.slice(i,next);i=next;continue;}
    }
    if(ch==='`'){
      let ticks=1;while(input[i+ticks]==='`')ticks++;
      const close=input.indexOf('`'.repeat(ticks),i+ticks);
      if(close!==-1){out+=input.slice(i,close+ticks);i=close+ticks;continue;}
    }
    if(ch==='\\'&&input[i+1]==='['){
      const close=input.indexOf('\\]',i+2);
      if(close!==-1){out+=put(input.slice(i+2,close),true);i=close+2;continue;}
    }
    if(ch==='\\'&&input[i+1]==='('){
      const close=input.indexOf('\\)',i+2);
      if(close!==-1&&!input.slice(i+2,close).includes('\n\n')){out+=put(input.slice(i+2,close),false);i=close+2;continue;}
    }
    if(ch==='\\'&&input.startsWith('\\begin{',i)){
      const m=input.slice(i).match(/^\\begin\{(equation\*?|align\*?|aligned|gather\*?|gathered|pmatrix|bmatrix|vmatrix|matrix|cases|split)\}/);
      if(m){
        const endTag=`\\end{${m[1]}}`;
        const close=input.indexOf(endTag,i+m[0].length);
        if(close!==-1){out+=put(input.slice(i,close+endTag.length),true);i=close+endTag.length;continue;}
      }
    }
    if(ch==='$'&&input[i+1]==='$'&&(i===0||input[i-1]!=='\\')){
      let close=i+2;
      while((close=input.indexOf('$$',close))!==-1&&input[close-1]==='\\')close+=2;
      if(close!==-1){out+=put(input.slice(i+2,close),true);i=close+2;continue;}
    }
    if(ch==='$'&&(i===0||input[i-1]!=='\\')&&input[i+1]!=='$'&&input[i+1]&&!/\s/.test(input[i+1])){
      const lineStart=input.lastIndexOf('\n',i-1)+1;
      const inTableRow=/^\s*\|/.test(input.slice(lineStart,i+1));
      let close=i+1,closeLen=0;
      while(close<len&&input[close]!=='\n'){
        if(input[close]==='\\'&&input[close+1]===')'){closeLen=2;break;}
        if(inTableRow&&input[close]==='|'&&input[close-1]!=='\\'&&/\s/.test(input[close-1]??'')&&/\s/.test(input[close+1]??''))break;
        if(input[close]==='$'&&input[close-1]!=='\\'&&input[close+1]!=='$'&&!/\s/.test(input[close-1])&&!/\d/.test(input[close+1]??'')){closeLen=1;break;}
        close++;
      }
      if(closeLen>0){
        const body=input.slice(i+1,close);
        if(body){out+=put(body,false);i=close+closeLen;continue;}
      }
    }
    out+=ch;i++;
  }
  return {text:out,formulas};
}
function restoreMath(text,formulas){
  if(!formulas?.length||!text||!text.includes('@@KGMATH'))return text;
  const nodes=[];let last=0;
  for(const m of text.matchAll(/@@KGMATH(\d+)@@/g)){
    if(m.index>last)nodes.push(text.slice(last,m.index));
    const item=formulas[Number(m[1])];
    nodes.push(item?math(item.source,item.display):m[0]);
    last=m.index+m[0].length;
  }
  if(last<text.length)nodes.push(text.slice(last));
  return nodes;
}
const HL_KEYWORDS=new Set('abstract|as|async|await|bool|break|case|catch|char|class|const|continue|def|default|del|delete|do|double|elif|else|enum|except|export|extends|false|False|finally|float|fn|for|from|function|global|go|if|impl|import|in|inline|int|interface|is|lambda|let|long|match|module|mut|namespace|new|nil|None|nonlocal|not|null|operator|or|and|pass|private|protected|pub|public|raise|readonly|return|self|short|signed|sizeof|static|struct|super|switch|template|this|throw|true|True|try|type|typedef|typename|typeof|undefined|union|unsigned|use|using|var|virtual|void|while|with|yield|SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|HAVING|LIMIT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|DROP|AS|AND|OR|NOT|NULL|DISTINCT'.split('|'));
function highlightCode(source,lang=''){
  const l=(lang||'').toLowerCase().trim();
  const isHashComment=/^(py|python|sh|bash|zsh|shell|yaml|yml|toml|r|ruby|rb|perl|dockerfile|makefile|ini|conf)$/.test(l);
  const isSql=/^sql$/.test(l);
  const isJson=/^json$/.test(l);
  const pattern=isJson
    ? /("(?:\\.|[^"\\])*")\s*:|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|\b(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g
    : /((?:\/\*[\s\S]*?\*\/)|(?:\/\/[^\n]*)|(?:#[^\n]*)|(?:--[^\n]*))|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[A-Za-z_]\w*)|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
  const frag=document.createDocumentFragment();
  let last=0;
  for(const m of source.matchAll(pattern)){
    const idx=m.index;
    if(idx>last)frag.append(source.slice(last,idx));
    if(isJson){
      if(m[1]){frag.append(el('span',{class:'hl-key'},m[1]),':');}
      else if(m[2])frag.append(el('span',{class:'hl-str'},m[2]));
      else if(m[3])frag.append(el('span',{class:'hl-kw'},m[3]));
      else if(m[4])frag.append(el('span',{class:'hl-num'},m[4]));
      last=idx+m[0].length;
      continue;
    }
    const [full,comment,str,dec,num,ident]=m;
    if(comment){
      const isComment=comment.startsWith('//')||comment.startsWith('/*')||(isHashComment&&comment.startsWith('#'))||(isSql&&comment.startsWith('--'))||(!l&&comment.startsWith('#'));
      frag.append(isComment?el('span',{class:'hl-com'},comment):comment);
    }else if(str){
      frag.append(el('span',{class:'hl-str'},str));
    }else if(dec){
      frag.append(el('span',{class:'hl-dec'},dec));
    }else if(num){
      frag.append(el('span',{class:'hl-num'},num));
    }else if(ident){
      if(HL_KEYWORDS.has(ident))frag.append(el('span',{class:'hl-kw'},ident));
      else if(/^[A-Z][A-Za-z0-9_]*$/.test(ident))frag.append(el('span',{class:'hl-type'},ident));
      else if(source[idx+full.length]==='(')frag.append(el('span',{class:'hl-fn'},ident));
      else frag.append(ident);
    }
    last=idx+full.length;
  }
  if(last<source.length)frag.append(source.slice(last));
  return frag;
}
let mermaidCounter=0;
function mermaidBlock(source){
  const wrap=el('div',{class:'mermaid-wrap'});
  const stage=el('div',{class:'mermaid-stage'},el('span',{class:'muted small'},'正在渲染图表…'));
  const codePre=el('pre',{class:'mermaid-source',hidden:true},el('code',{},source));
  let showingSource=false;
  const toggleBtn=el('button',{type:'button',class:'mermaid-toggle',onclick:()=>{
    showingSource=!showingSource;
    stage.hidden=showingSource;
    codePre.hidden=!showingSource;
    toggleBtn.textContent=showingSource?'查看图表':'源码';
  }},'源码');
  const copyBtn=ib('copy','复制 Mermaid 源码',act(async()=>{await navigator.clipboard.writeText(source);notice('已复制 Mermaid 源码');}));
  wrap.append(el('div',{class:'code-toolbar'},el('span',{},'Mermaid 图表'),el('div',{class:'mermaid-actions'},toggleBtn,copyBtn)),stage,codePre);
  void loadScript('/vendor/mermaid.min.js').then(async()=>{
    const m=window.mermaid;if(!m)throw new Error('mermaid missing');
    const dark=document.documentElement.dataset.theme==='dark';
    m.initialize({startOnLoad:false,securityLevel:'strict',theme:dark?'dark':'neutral',fontFamily:'inherit'});
    const id=`kg-mermaid-${++mermaidCounter}`;
    const {svg}=await m.render(id,source.trim());
    if(!stage.isConnected&&!wrap.isConnected)return;
    const parsed=new DOMParser().parseFromString(svg,'image/svg+xml');
    const svgEl=parsed.querySelector('svg');
    if(svgEl){svgEl.removeAttribute('height');stage.replaceChildren(document.importNode(svgEl,true));}
    else throw new Error('empty svg');
  }).catch(()=>{
    stage.hidden=true;codePre.hidden=false;toggleBtn.hidden=true;
  });
  return wrap;
}
function codeBlock(text,lang){
  if((lang||'').trim().toLowerCase()==='mermaid')return mermaidBlock(text);
  const codeEl=el('code',{});
  codeEl.append(highlightCode(text,lang));
  return el('div',{class:'code-wrap'},el('div',{class:'code-toolbar'},el('span',{},lang||'代码'),ib('copy','复制代码',act(async()=>{await navigator.clipboard.writeText(text);notice('已复制代码');}))),el('pre',{},codeEl));
}
function token(t,formulas){
  const children=()=>t.tokens?.map(child=>token(child,formulas))??restoreMath(t.text??'',formulas);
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
    case 'list':return el(t.ordered?'ol':'ul',{start:t.ordered?t.start:undefined},t.items.map(item=>el('li',{},item.task?`${item.checked?'☑':'☐'} `:'',item.tokens.map(child=>token(child,formulas)))));
    case 'table':return el('div',{class:'table-wrap'},el('table',{},el('thead',{},el('tr',{},t.header.map(c=>el('th',{},c.tokens.map(child=>token(child,formulas)))))),el('tbody',{},t.rows.map(row=>el('tr',{},row.map(c=>el('td',{},c.tokens.map(child=>token(child,formulas)))))))));
    case 'link':{
      const href=safeHttpUrl(t.href);
      return href
        ? el('a',{class:'reference',href,target:'_blank',rel:'noopener noreferrer',title:href},children())
        : el('span',{class:'reference',title:t.href},children());
    }
    case 'image':return `[图片：${t.text??''}]`;
    case 'html':return restoreMath(t.raw??t.text??'',formulas);
    default:return restoreMath(t.text??t.raw??'',formulas);
  }
}
const conceptStatus={unseen:'未学',solid:'稳固',fragile:'脆弱',regressed:'回退',skipped:'跳过'};
export function conceptBadges(ids,knownSet=[],definitions=[]){
  const pills=(ids??[]).flatMap(id=>{
    const item=knownSet.find(c=>c.conceptId===id),definition=definitions.find(c=>c.id===id);
    if(!item&&!definition)return [];
    const status=Object.hasOwn(conceptStatus,item?.status)?item.status:'unseen';
    return [el('span',{class:'concept-pill concept-'+status,'data-concept-id':id,title:item?.scopeNote??definition?.scopeNote??''},el('span',{},item?.name??definition.name),el('span',{class:'concept-status'},conceptStatus[status]))];
  });
  return pills.length?el('div',{class:'concept-strip','aria-label':'本节核心概念'},pills):null;
}
function unescapeProseNewlines(input){
  if(!input||!input.includes('\\n'))return input;
  let out='',i=0,len=input.length;
  while(i<len){
    const ch=input[i];
    if((ch==='`'||ch==='~')&&input.slice(i,i+3)===ch.repeat(3)&&(i===0||input[i-1]==='\n')){
      const fence=ch.repeat(3);
      const end=input.indexOf(`\n${fence}`,i+3);
      if(end!==-1){const closeEnd=input.indexOf('\n',end+4);const next=closeEnd===-1?len:closeEnd+1;out+=input.slice(i,next);i=next;continue;}
    }
    if(ch==='`'){
      let ticks=1;while(input[i+ticks]==='`')ticks++;
      const close=input.indexOf('`'.repeat(ticks),i+ticks);
      if(close!==-1){out+=input.slice(i,close+ticks);i=close+ticks;continue;}
    }
    if(ch==='\\'&&input[i+1]==='n'&&(i===0||input[i-1]!=='\\')&&!/^[a-z]{2}/.test(input.slice(i+2,i+4))){
      out+='\n';i+=2;continue;
    }
    out+=ch;i++;
  }
  return out;
}
export function markdown(text,options={}){
  const result=el('div',{class:'markdown'});
  try{
    const {text:safeRaw,formulas}=extractMath(text??'');
    const safe=options.unescapeBreaks?unescapeProseNewlines(safeRaw):safeRaw;
    for(const t of marked.lexer(safe,{gfm:true,breaks:true}))result.append(...[token(t,formulas)].flat(Infinity));
  }catch{result.textContent=text??'';}
  return result;
}
const traceDisclosure=new Map();
function formatTraceDuration(ms){
  if(!Number.isFinite(ms)||ms<0)return '';
  if(ms<1000)return '<1s';
  const sec=Math.round(ms/1000);
  if(sec<60)return `${sec}s`;
  const m=Math.floor(sec/60),s=sec%60;
  return s?`${m}m ${s}s`:`${m}m`;
}
function siteIcon(host){
  const wrap=el('span',{class:'web-source-icon'});
  const fallback=icon('globe',13);
  fallback.classList.add('web-source-fallback');
  wrap.append(fallback);
  if(host&&/^[a-z0-9.-]+$/i.test(host)){
    const img=el('img',{src:`https://${host}/favicon.ico`,alt:'',referrerpolicy:'no-referrer',loading:'lazy',class:'web-source-favicon'});
    img.addEventListener('load',()=>{if(img.naturalWidth>0){img.classList.add('loaded');fallback.classList.add('hidden');}else img.remove();},{once:true});
    img.addEventListener('error',()=>img.remove(),{once:true});
    wrap.append(img);
  }
  return wrap;
}
function webSourcePill(item){
  const href=safeHttpUrl(item?.url);
  const host=item?.host||(href?new URL(href).hostname:'');
  const label=host||item?.title||item?.url||'网页';
  const tip=item?.title&&item.title!==label?`${item.title}\n${href??item.url}`:(href??item?.url??label);
  if(!href)return el('span',{class:'web-source-pill',title:tip},siteIcon(host),el('span',{class:'web-source-host'},label));
  return el('a',{class:'web-source-pill',href,target:'_blank',rel:'noopener noreferrer',title:tip},siteIcon(host),el('span',{class:'web-source-host'},label));
}
function traceDetails(key,defaultOpen,className,summaryContent,bodyContent){
  const open=traceDisclosure.has(key)?traceDisclosure.get(key):defaultOpen;
  const details=el('details',{class:className,open});
  details.addEventListener('toggle',()=>{if(details.open!==open||traceDisclosure.has(key))traceDisclosure.set(key,details.open);});
  details.append(el('summary',{class:'trace-summary'},summaryContent,icon('down',14)),bodyContent);
  return details;
}
export function messageTrace(trace,live=null){
  const runId=live?.runId||trace?.runId||'msg';
  const thinking=live?live.thinking:trace?.thinking;
  const searched=live?live.searched:(trace?.searched??[]);
  const opened=live?live.opened:(trace?.opened??[]);
  const activeTool=live?.activeTool??null;
  const isThinking=Boolean(live&&!live.done&&!live.thinkingEndedAt);
  const durationMs=live
    ? (live.thinkingEndedAt?Math.max(0,live.thinkingEndedAt-live.startedAt):Math.max(0,Date.now()-live.startedAt))
    : trace?.durationMs;
  const hasWeb=Boolean(searched?.length||opened?.length||activeTool?.name==='web_search'||activeTool?.name==='web_fetch');
  const hasThinking=Boolean(thinking&&thinking.trim());
  if(!live&&durationMs==null&&!hasThinking&&!hasWeb)return null;
  const root=el('div',{class:'message-trace'});
  if(isThinking){
    const sec=Math.max(1,Math.floor((Date.now()-(live.startedAt||Date.now()))/1000));
    const label=el('span',{'data-live-since':String(live.startedAt||Date.now())},`思考中… ${sec}s`);
    const head=el('span',{class:'trace-think-label live'},el('i',{class:'breathe-dot','aria-hidden':'true'}),label);
    if(hasThinking){
      root.append(traceDetails(`${runId}:think`,false,'trace-block trace-think',head,el('div',{class:'trace-think-body'},thinking)));
    }else{
      root.append(el('div',{class:'trace-block trace-think-static'},head));
    }
  }else if(durationMs!=null||hasThinking){
    const dur=formatTraceDuration(durationMs);
    const title=dur?`思考了 ${dur}`:'思考过程';
    if(hasThinking){
      root.append(traceDetails(`${runId}:think`,false,'trace-block trace-think',el('span',{class:'trace-think-label'},title),el('div',{class:'trace-think-body'},thinking)));
    }else if(dur){
      root.append(el('div',{class:'trace-block trace-think-static'},el('span',{class:'trace-think-label'},title)));
    }
  }
  if(hasWeb){
    const webActive=activeTool?.name==='web_search'||activeTool?.name==='web_fetch';
    const webTitle=webActive?(activeTool.name==='web_fetch'?'正在打开页面…':'正在搜索网页…'):'已搜索网页';
    const branches=[];
    if(searched?.length||activeTool?.name==='web_search'){
      const countText=searched?.length?`已搜索 ${searched.length} 个网站`:'正在搜索网站…';
      const searchHead=el('span',{class:'trace-branch-label'},icon('globe',14),el('span',{},countText));
      if(searched?.length){
        const pills=el('div',{class:'web-source-list'},searched.map(webSourcePill));
        branches.push(traceDetails(`${runId}:sites`,true,'trace-branch',searchHead,pills));
      }else{
        branches.push(el('div',{class:'trace-branch-static'},searchHead));
      }
    }
    if(opened?.length||activeTool?.name==='web_fetch'){
      const openText=opened?.length?`已打开页面${opened.length>1?` (${opened.length})`:''}`:'正在打开页面…';
      const openHead=el('span',{class:'trace-branch-label'},icon('globe',14),el('span',{},openText));
      if(opened?.length){
        const pills=el('div',{class:'web-source-list'},opened.map(webSourcePill));
        branches.push(traceDetails(`${runId}:opened`,true,'trace-branch',openHead,pills));
      }else{
        branches.push(el('div',{class:'trace-branch-static'},openHead));
      }
    }
    const webHead=el('span',{class:'trace-web-label'},el('span',{class:`trace-web-badge${webActive?' active':''}`},icon('search',12)),el('span',{},webTitle));
    root.append(traceDetails(`${runId}:web`,true,'trace-block trace-web',webHead,el('div',{class:'trace-tree'},branches)));
  }
  return root.childNodes.length?root:null;
}
export function bytes(base64){return Uint8Array.from(atob(base64),c=>c.charCodeAt(0));}
const loadedScripts=new Map();
function loadScript(src){
  if(loadedScripts.has(src))return loadedScripts.get(src);
  const p=new Promise((resolve,reject)=>{
    const s=document.createElement('script');s.src=src;s.async=true;
    s.onload=()=>resolve();s.onerror=()=>{loadedScripts.delete(src);reject(new Error(`加载预览组件失败：${src}`));};
    document.head.append(s);
  });
  loadedScripts.set(src,p);return p;
}
export async function pdfPreview(data,container,signal){
  const pdf=await import('/vendor/pdf.mjs');if(signal.aborted)return;
  pdf.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const loading=pdf.getDocument({data,isEvalSupported:false,enableXfa:false,useWasm:false,stopAtErrors:true});
  signal.addEventListener('abort',()=>void loading.destroy().catch(()=>{}),{once:true});
  const doc=await loading.promise;if(signal.aborted)return;
  let number=1,zoom=1,busy=false;
  const pageArea=el('div',{class:'pdf-page'});
  const pageInput=el('input',{type:'number',min:1,max:doc.numPages,value:1,class:'viewer-page-input','aria-label':'跳转页码'});
  const totalLabel=el('span',{class:'muted small'},`/ ${doc.numPages}`);
  const zoomLabel=el('span',{class:'viewer-zoom-label'},'100%');
  const prior=ib('left','上一页',act(()=>render(number-1)));
  const next=ib('right','下一页',act(()=>render(number+1)));
  const zoomOut=ib('minus','缩小',act(()=>{zoom=Math.max(0.5,+(zoom-0.2).toFixed(2));return render(number);}));
  const zoomIn=ib('plus','放大',act(()=>{zoom=Math.min(2.6,+(zoom+0.2).toFixed(2));return render(number);}));
  const fitBtn=ib('focus','适应宽度',act(()=>{zoom=1;return render(number);}));
  pageInput.onchange=()=>{const n=Number(pageInput.value);if(Number.isInteger(n)&&n>=1&&n<=doc.numPages)void render(n);else pageInput.value=String(number);};
  const toolbar=el('div',{class:'viewer-toolbar'},
    el('div',{class:'viewer-group'},prior,pageInput,totalLabel,next),
    el('div',{class:'viewer-group'},zoomOut,zoomLabel,zoomIn,fitBtn)
  );
  container.replaceChildren(el('div',{class:'office-viewer pdf-viewer'},toolbar,pageArea));
  async function render(pageNo){
    if(busy||signal.aborted||pageNo<1||pageNo>doc.numPages)return;
    busy=true;prior.disabled=next.disabled=true;
    try{
      const page=await doc.getPage(pageNo);
      const baseViewport=page.getViewport({scale:1});
      const availWidth=Math.max(480,(pageArea.clientWidth||920)-48);
      const fitScale=Math.min(1.6,availWidth/baseViewport.width);
      const scale=fitScale*zoom;
      const dpr=Math.min(2,window.devicePixelRatio||1);
      const viewport=page.getViewport({scale:scale*dpr});
      const canvas=el('canvas',{width:Math.ceil(viewport.width),height:Math.ceil(viewport.height),'aria-label':`PDF 第 ${pageNo} 页`});
      canvas.style.width=`${Math.ceil(viewport.width/dpr)}px`;
      canvas.style.height=`${Math.ceil(viewport.height/dpr)}px`;
      await page.render({canvas,viewport}).promise;
      if(!signal.aborted){
        number=pageNo;pageInput.value=String(number);
        zoomLabel.textContent=`${Math.round(zoom*100)}%`;
        pageArea.replaceChildren(canvas);
      }
    }finally{busy=false;prior.disabled=number<=1;next.disabled=number>=doc.numPages;}
  }
  await render(1);
}
export async function docxPreview(data,container,signal){
  await loadScript('/vendor/jszip.min.js');
  await loadScript('/vendor/docx-preview.min.js');
  if(signal.aborted)return;
  let zoom=1;
  const zoomLabel=el('span',{class:'viewer-zoom-label'},'100%');
  const stage=el('div',{class:'docx-stage-host'});
  const scroller=el('div',{class:'office-scroller docx-scroller'},stage);
  const applyZoom=()=>{stage.style.zoom=String(zoom);zoomLabel.textContent=`${Math.round(zoom*100)}%`;};
  const toolbar=el('div',{class:'viewer-toolbar'},
    el('span',{class:'muted small'},'Word 原生分页视图'),
    el('div',{class:'viewer-group'},
      ib('minus','缩小',()=>{zoom=Math.max(0.5,+(zoom-0.15).toFixed(2));applyZoom();}),
      zoomLabel,
      ib('plus','放大',()=>{zoom=Math.min(2.0,+(zoom+0.15).toFixed(2));applyZoom();}),
      ib('focus','重置 100%',()=>{zoom=1;applyZoom();})
    )
  );
  container.replaceChildren(el('div',{class:'office-viewer docx-viewer'},toolbar,scroller));
  await window.docx.renderAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),stage,null,{
    className:'docx-render',inWrapper:true,ignoreWidth:false,ignoreHeight:false,
    breakPages:true,renderHeaders:true,renderFooters:true,renderFootnotes:true,useBase64URL:true,
  });
}
export async function pptxPreview(data,container,signal,fallbackRenderer){
  await loadScript('/vendor/pptx-preview.umd.js');
  if(signal.aborted)return;
  let mode='slide',previewer=null;
  const host=el('div',{class:'pptx-stage-host'});
  const scroller=el('div',{class:'office-scroller pptx-scroller'},host);
  const modeSlide=el('button',{type:'button',class:'viewer-seg active',onclick:()=>{if(mode!=='slide'){mode='slide';void mount();}}},'幻灯片翻页');
  const modeList=el('button',{type:'button',class:'viewer-seg',onclick:()=>{if(mode!=='list'){mode='list';void mount();}}},'连续浏览');
  const toolbar=el('div',{class:'viewer-toolbar'},
    el('span',{class:'muted small'},'PowerPoint 16:9 画布视图'),
    el('div',{class:'viewer-group'},modeSlide,modeList)
  );
  container.replaceChildren(el('div',{class:'office-viewer pptx-viewer'},toolbar,scroller));
  const arrayBuffer=data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);
  const cleanup=()=>{try{previewer?.destroy?.();}catch{}previewer=null;};
  signal.addEventListener('abort',cleanup,{once:true});
  async function mount(){
    cleanup();
    modeSlide.classList.toggle('active',mode==='slide');
    modeList.classList.toggle('active',mode==='list');
    host.replaceChildren();
    const width=Math.min(960,Math.max(600,(scroller.clientWidth||920)-48));
    const height=Math.round(width*9/16);
    try{
      previewer=window.pptxPreview.init(host,{width,height,mode});
      await previewer.preview(arrayBuffer);
    }catch{
      if(!signal.aborted&&fallbackRenderer)scroller.replaceChildren(fallbackRenderer());
    }
  }
  await mount();
}
