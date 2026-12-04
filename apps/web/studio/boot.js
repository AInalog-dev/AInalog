import {createLayout,attachSchematicChrome} from './layout.js';
import {fetchWithRetry,importWithRetry,isTransientModuleError} from './import-retry.js';
import {installWorkbenchTitleGuard} from './title.js';

installWorkbenchTitleGuard(document);

function mark(name){performance.mark('circuitgit:'+name);}
function hardReload(){
  try{
    const url=new URL(location.href);
    url.searchParams.set('_reload',String(Date.now()));
    location.replace(url.href);
  }catch{
    location.reload();
  }
}
async function start(){
  // Keep pinned multi-file RNL closures intact when descending subcircuits (native=1)
  // or jumping roots from the hierarchy panel (studio=1), without modifying vendored RNL.
  try{
    const url=new URL(location.href);
    let changed=false;
    if(url.searchParams.get('native')!=='1'){url.searchParams.set('native','1');changed=true;}
    if(url.searchParams.get('studio')!=='1'){url.searchParams.set('studio','1');changed=true;}
    if(url.searchParams.has('_reload')){url.searchParams.delete('_reload');changed=true;}
    if(changed)history.replaceState(history.state,'',url.href);
  }catch{}
  // Fetch the inert RNL component HTML template in parallel with Dockview layout setup.
  const templateFetch=fetchWithRetry(new URL('../vendor/rnl-viewer/index.html',import.meta.url));
  const ui=await createLayout();
  mark('layout-ready');
  document.body.dataset.workbenchState='layout-ready';
  // The pinned upstream HTML is used only as inert component markup. No upstream startup script runs.
  const response=await templateFetch;
  if(!response.ok)throw Error('原理图组件读取失败 ('+response.status+')');
  const template=new DOMParser().parseFromString(await response.text(),'text/html');
  const source=template.getElementById('app'),app=document.getElementById('app');
  if(!source||!template.querySelector('.statusbar'))throw Error('原理图组件结构不兼容');
  app.replaceChildren(...source.childNodes);app.classList.add('workbench-component-loading');app.inert=true;
  document.querySelector('.statusbar').append(...template.querySelector('.statusbar').childNodes);
  for(const id of ['page-switch','hover-tip','pick-list']){const el=template.getElementById(id);if(el)document.body.append(el);}
  // Circuit progress stays inside its panel; menus and other windows remain usable.
  document.querySelector('main.drawing').append(template.getElementById('loading'));
  attachSchematicChrome();
  const onRetry=attempt=>ui.notify(`网络波动，正在自动重试加载工作台（第 ${attempt} 次）…`,{kind:'info'});
  const controller=importWithRetry(()=>import('../demo/main.js'),new URL('../demo/main.js',import.meta.url),{onRetry});
  const schematic=importWithRetry(()=>import('./schematic.js'),new URL('./schematic.js',import.meta.url),{onRetry})
    .then(adapter=>adapter.startSchematic());
  const [,module]=await Promise.all([schematic,controller]);
  app.classList.remove('workbench-component-loading');app.removeAttribute('aria-busy');app.inert=false;
  window.dispatchEvent(new Event('resize'));
  mark('renderer-ready');
  await module.mountStudio({ui});
  if(document.body.dataset.studioState==='error'){document.body.dataset.workbenchState='error';return;}
  if(window.viewer?.doc)mark('schematic-ready');
  document.body.dataset.workbenchState='ready';
}
start().catch(error=>{
  document.body.dataset.workbenchState='error';
  const app=document.getElementById('app');app?.classList.remove('workbench-component-loading');app?.removeAttribute('aria-busy');if(app)app.inert=false;
  const root=document.getElementById('empty')||app||document.body;
  const message=document.createElement('p');message.className='workbench-panel-error';message.setAttribute('role','alert');
  const hint=isTransientModuleError(error)?'（通常是 GitHub Pages 刚更新或网络波动导致模块拉取中断，点击下方按钮强制刷新即可恢复）':'';
  message.textContent='电路加载失败：'+error.message+hint;
  const retry=document.createElement('button');retry.type='button';retry.textContent='强制重新加载';retry.onclick=hardReload;message.append(document.createElement('br'),retry);root.replaceChildren(message);
  console.error(error);
});
