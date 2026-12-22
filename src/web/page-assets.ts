const js='text/javascript; charset=utf-8';
const assets=new Map([
  ...['light','dark'].flatMap(theme=>['favicon-16','favicon-32','icon-64','knowgent-icon','icon-256','knowgent-logo'].map(name=>[`/assets/brand/${theme}/${name}.png`,[`../../web/assets/brand/${theme}/${name}.png`,'image/png']] as [string,string[]])),
  ['/favicon.ico',['../../web/assets/brand/light/favicon.ico','image/x-icon']],
  ['/', ['../../web/index.html','text/html; charset=utf-8']],
  ['/ui/style.css',['../../web/style.css','text/css; charset=utf-8']],
  ['/ui/theme.css',['../../web/theme.css','text/css; charset=utf-8']],
  ['/ui/fonts.css',['../../web/fonts.css','text/css; charset=utf-8']],
  ...['geist-71dab8bedba3','geist-mono-0e746fc18223','source-han-sans-cn-f87772cec174'].map(name=>[`/fonts/${name}.woff2`,[`../../web/fonts/${name}.woff2`,'font/woff2']] as [string,string[]]),
  ...['app','api','dom','canvas','content','brand','known-set-graph'].map(name=>[`/ui/${name}.js`,[`../../web/${name}.js`,js]] as [string,string[]]),
  ['/vendor/marked.js',['../../node_modules/marked/lib/marked.esm.js',js]],
  ['/vendor/katex.js',['../../node_modules/katex/dist/katex.mjs',js]],
  ['/vendor/pdf.mjs',['../../node_modules/pdfjs-dist/build/pdf.mjs',js]],
  ['/vendor/pdf.worker.mjs',['../../node_modules/pdfjs-dist/build/pdf.worker.mjs',js]],
]);
export const pagePolicy="default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; font-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
export function pageAsset(path:string){const asset=assets.get(path);return asset?{file:new URL(asset[0],import.meta.url),mime:asset[1],cache:path.startsWith('/fonts/')?'public, max-age=31536000, immutable':'no-store'}:undefined;}
