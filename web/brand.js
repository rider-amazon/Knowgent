// Keep native PNG artwork untouched; picture selects resolution and theme.
const root='/assets/brand';
const systemDark=matchMedia('(prefers-color-scheme: dark)');
const themeMode=()=>document.documentElement.dataset.theme??'system';
const darkMedia=theme=>theme==='dark'?'all':theme==='light'?'not all':systemDark.media;
const imageSet=theme=>`${root}/${theme}/icon-64.png 64w, ${root}/${theme}/knowgent-icon.png 128w, ${root}/${theme}/icon-256.png 256w, ${root}/${theme}/knowgent-logo.png 512w`;

export function brandLogo(size){
  const picture=document.createElement('picture');picture.className='brand-logo';picture.style.width=`${size}px`;picture.style.height=`${size}px`;
  const source=document.createElement('source');source.media=darkMedia(themeMode());source.srcset=imageSet('dark');source.sizes=`${size}px`;
  const image=document.createElement('img');image.alt='Knowgent';image.width=size;image.height=size;image.src=`${root}/light/icon-64.png`;image.srcset=imageSet('light');image.sizes=`${size}px`;image.decoding='async';
  picture.append(source,image);return picture;
}
export function syncBrandTheme(theme=themeMode()){
  document.querySelectorAll('.brand-logo source').forEach(source=>{source.media=darkMedia(theme);});
  const variant=theme==='dark'||theme!=='light'&&systemDark.matches?'dark':'light';
  for(const size of [16,32]){const link=document.querySelector(`#favicon-${size}`);if(link)link.href=`${root}/${variant}/favicon-${size}.png`;}
}
systemDark.addEventListener('change',()=>syncBrandTheme());
syncBrandTheme();
