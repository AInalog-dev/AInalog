import {stylesheet} from './styles.js';
import {importWithRetry} from './import-retry.js';

const TITLES={simulation:'仿真',ai:'AI',versions:'版本管理',waveforms:'波形',veriloga:'Verilog-A'};
const node=(tag,cls,text)=>{const e=document.createElement(tag);e.className=cls;if(text)e.textContent=text;return e;};
let pending;

export function createLayout(){
  return pending ||= buildLayout();
}
async function buildLayout(){
  // Start the Dockview download alongside CSS, without constructing an intermediate layout.
  const dock=importWithRetry(()=>import('./dockview/layout.js'),new URL('./dockview/layout.js',import.meta.url));
  await Promise.all([stylesheet('./theme.css'),stylesheet('./style.css')]);
  const ui=createChrome();
  return (await dock).mountDockview(ui);
}

function createChrome(){
  document.body.classList.add('ic-studio');document.title='AInalog';
  const toolbar=node('header','studio-toolbar');toolbar.id='studio-toolbar';
  toolbar.innerHTML='<strong class="studio-brand"><span><em class="brand-ai">AI</em>nalog</span></strong><label class="studio-project-label"><span class="studio-field-lbl">项目</span><select id="studio-project" aria-label="项目" disabled></select></label><label class="studio-entry-label"><span class="studio-field-lbl">视图入口</span><select id="studio-entry" aria-label="视图入口" disabled></select></label><label class="studio-run-label"><span class="studio-field-lbl">运行</span><select id="studio-run" aria-label="已保存运行" disabled><option value="">未选择运行</option></select></label><span id="studio-identity"></span><button id="studio-simulation-toggle" type="button">仿真</button><button id="studio-ai-toggle" type="button">AI</button>';
  const brand=toolbar.querySelector('.studio-brand'),logo=document.createElement('img');
  logo.src=new URL('../branding/ainalog.svg',import.meta.url);logo.alt='';brand.prepend(logo);
  if(!document.querySelector('link[rel="icon"]')){const fav=document.createElement('link');fav.rel='icon';fav.type='image/svg+xml';fav.href=new URL('../branding/ainalog-small.svg',import.meta.url);document.head.append(fav);}
  document.getElementById('menubar').after(toolbar);
  const slots={};
  for(const [id,title] of Object.entries(TITLES)){
    const element=node('div','studio-dock-content');element.id='studio-'+id+'-content';
    element.append(node('p','studio-empty',title+'加载中…'));
    const listeners=new Set();let shown=false;
    slots[id]={element,onVisibility(fn){listeners.add(fn);return()=>listeners.delete(fn);},visibilityChanged(value){shown=value;for(const fn of listeners)fn(value);},isVisible:()=>shown,
      setBadge(text){const button=document.getElementById('studio-'+id+'-toggle');if(button)button.textContent=title+(text?' · '+text:'');}};
  }
  const toastHost=node('div','studio-toast-host');toastHost.id='studio-toast-host';
  const message=node('span','studio-notification');message.id='studio-message';message.setAttribute('role','status');message.hidden=true;
  const plotBadge=node('span','studio-plot-state');plotBadge.id='studio-plot-state';plotBadge.hidden=true;
  toastHost.append(plotBadge,message);
  document.body.append(toastHost);
  let hideTimer=null;
  message.onclick=()=>{if(hideTimer){clearTimeout(hideTimer);hideTimer=null;}message.hidden=true;};
  attachSchematicChrome();
  return {slots,notify(text,{kind='info',silent=false}={}){
    if(hideTimer){clearTimeout(hideTimer);hideTimer=null;}
    const next=String(text||'');
    message.textContent=next;message.dataset.kind=kind;message.title=next;
    if(!next||silent){message.hidden=true;return;}
    message.hidden=false;
    hideTimer=setTimeout(()=>{message.hidden=true;hideTimer=null;},kind==='error'||kind==='warning'?6500:4000);
  },setNativeState({loading=false,hidden=false}={}){document.body.classList.toggle('studio-native-loading',loading);document.body.classList.toggle('studio-native-hidden',hidden);}};
}

/** Called again when the deferred schematic DOM is installed. */
export function attachSchematicChrome(){
  const drawing=document.querySelector('main.drawing');if(!drawing||document.getElementById('studio-provenance'))return;
  const provenance=node('div','studio-provenance');provenance.id='studio-provenance';
  provenance.innerHTML='<span id="studio-native-note">正在读取电路…</span><label id="studio-history-label" hidden><input id="studio-history" type="checkbox"> 显示历史几何</label><button id="studio-source-button" type="button" title="查看 / 编辑源码…" disabled>源码…</button>';
  drawing.insertBefore(provenance,document.getElementById('canvas'));
}
