const js='text/javascript; charset=utf-8';
const assets=new Map([
  ['/', ['../../web/index.html','text/html; charset=utf-8']],
  ['/ui/style.css',['../../web/style.css','text/css; charset=utf-8']],
  ...['app','api','dom','canvas','content'].map(name=>[`/ui/${name}.js`,[`../../web/${name}.js`,js]] as [string,string[]]),
  ['/vendor/marked.js',['../../node_modules/marked/lib/marked.esm.js',js]],
  ['/vendor/katex.js',['../../node_modules/katex/dist/katex.mjs',js]],
  ['/vendor/pdf.mjs',['../../node_modules/pdfjs-dist/build/pdf.mjs',js]],
  ['/vendor/pdf.worker.mjs',['../../node_modules/pdfjs-dist/build/pdf.worker.mjs',js]],
]);
export const pagePolicy="default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
export function pageAsset(path:string){const asset=assets.get(path);return asset?{file:new URL(asset[0],import.meta.url),mime:asset[1]}:undefined;}
