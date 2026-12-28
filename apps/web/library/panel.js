import {
  createLibraryClient,
  filterLibraries,
  classifyLibraryHierarchy,
  formatLibraryName,
  formatViewLabel,
  displayViewsForCell,
  prepareLocalLibraries,
  countArchivedLocalItems,
  availableViewTypesForCell,
  normalizeLiveCatalog,
  mergeLiveAndPublishedLibraries,
  buildCreateViewArgs,
  isManifestView,
  buildDeleteArgs,
} from './model.js';
import {verilogaModuleBasename} from './veriloga.js';

function formatBytes(bytes){
  if(!Number.isFinite(bytes)||bytes<0)return '';
  if(bytes<1024)return `${bytes} B`;
  if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;
  return `${(bytes/(1024*1024)).toFixed(2)} MB`;
}

/** Library browser & CRUD manager paired with the existing RNL workspace; only explicit opens load circuit files. */
export function mountLibraryManager({
  toolbar,
  libraryPane,
  onOpen,
  onOpenVerilogA=null,
  onReference,
  getReferenceSource=null,
  onImportLocal=null,
  remoteLibrary=null,
  onSelection=()=>{},
  notify=()=>{},
  client=createLibraryClient(),
  bridge=null,
  onConnect=null,
  onMutated=null,
}){
  const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
  const button=(label,action)=>{const b=el('button',label);b.type='button';b.onclick=action;return b;};
  const css=el('link');css.rel='stylesheet';css.href=new URL('./style.css',import.meta.url).href;document.head.append(css);
  const dialog=el('dialog',undefined,'cg-library-manager');dialog.setAttribute('aria-label','Library Manager');

  // Header with Local vs Remote Library tabs + Import Local Netlist unified in one Library Manager
  const head=el('header'),headLeft=el('div',undefined,'cg-library-head-left'),title=el('h2','Library Manager');
  const scopeTabs=el('div',undefined,'cg-library-scope-tabs');scopeTabs.setAttribute('role','tablist');
  const localTabBtn=el('button',undefined,'cg-library-scope-tab is-active');localTabBtn.type='button';localTabBtn.setAttribute('role','tab');localTabBtn.setAttribute('aria-selected','true');localTabBtn.dataset.scope='local';localTabBtn.append(document.createTextNode('本地电路库'));
  const remoteTabBtn=el('button',undefined,'cg-library-scope-tab');remoteTabBtn.type='button';remoteTabBtn.setAttribute('role','tab');remoteTabBtn.setAttribute('aria-selected','false');remoteTabBtn.dataset.scope='remote';
  const remoteTabBadge=el('span','未连接','cg-library-scope-badge is-offline');
  remoteTabBtn.append(document.createTextNode('远端服务器库'),remoteTabBadge);
  if(remoteLibrary){scopeTabs.append(localTabBtn,remoteTabBtn);}else{scopeTabs.hidden=true;}
  headLeft.append(title,scopeTabs);
  const headRight=el('div',undefined,'cg-library-head-right');
  if(typeof onImportLocal==='function'){
    const importLocalBtn=button('+ 导入本地网表',()=>{dialog.close();onImportLocal();});
    importLocalBtn.className='cg-library-import-btn';
    importLocalBtn.dataset.action='import-local-netlist';
    importLocalBtn.title='从本机导入 Spectre / SPICE / RNL 网表或项目文件夹';
    headRight.append(importLocalBtn);
  }
  const close=button('关闭',()=>dialog.close());
  headRight.append(close);
  head.append(headLeft,headRight);

  // --- Pane 1: Local / Built-in Libraries ---
  const localPane=el('div',undefined,'cg-library-pane');localPane.dataset.scopePane='local';
  const tools=el('div',undefined,'cg-library-tools'),search=el('input');search.type='search';search.placeholder='搜索本地项目、5T-OTA、顶层或子模块';search.setAttribute('aria-label','搜索库、单元或视图');
  const archiveLabel=el('label',undefined,'cg-library-archive-toggle'),archiveToggle=document.createElement('input');archiveToggle.type='checkbox';archiveToggle.checked=false;archiveLabel.append(archiveToggle,document.createTextNode('显示历史归档'));archiveLabel.hidden=true;
  const refresh=button('刷新目录',()=>void load());
  tools.append(search,archiveLabel,refresh);
  const reference=button('打开 5T-OTA',()=>void openReference());
  if(typeof onReference==='function')tools.append(reference);
  const crudBar=el('div',undefined,'cg-library-crud-bar');
  const crudDrawer=el('form',undefined,'cg-library-crud-drawer');crudDrawer.hidden=true;
  const status=el('p',undefined,'cg-library-status');status.setAttribute('role','status');
  const columns=el('div',undefined,'cg-library-columns');
  function column(label,key){const box=el('label'),name=el('span',label),select=el('select');select.size=10;select.dataset.libraryField=key;select.setAttribute('aria-label',label);box.append(name,select);columns.append(box);return select;}
  const libraries=column('Project / Library · 本地项目','library'),cells=column('Hierarchy · 顶层与模块','cell'),views=column('View · 视图','view');
  const description=el('div',undefined,'cg-library-description'),crumb=el('strong'),summary=el('p');description.append(crumb,summary);
  const preview=el('section',undefined,'cg-library-preview');preview.hidden=true;const previewTitle=el('h3'),previewText=el('pre'),previewFiles=el('label','视图文件'),previewFile=el('select');previewFile.setAttribute('aria-label','视图文件');previewFiles.style.cssText='display:grid;gap:5px';previewFile.style.cssText='width:100%;font:inherit;padding:5px';previewFiles.append(previewFile);preview.append(previewFiles,previewTitle,previewText);
  const footer=el('footer'),basis=el('span','本地 / 内置电路库；打开顶层原理图后可双击下钻任意子模块'),footerActions=el('div',undefined,'cg-library-footer-actions'),openTop=button('打开项目顶层',()=>void openProjectTop()),open=button('打开视图',()=>void openSelected());footerActions.append(openTop,open);footer.append(basis,footerActions);
  localPane.append(tools,crudBar,crudDrawer,status,columns,description,preview,footer);

  // --- Pane 2: Remote EDA Server Libraries (Virtuoso / SSH via SpiceOwl Connector) ---
  const remotePane=el('div',undefined,'cg-library-pane');remotePane.dataset.scopePane='remote';remotePane.hidden=true;
  dialog.append(head,localPane,remotePane);document.body.append(dialog);

  const launcher=button('电路库',()=>show());launcher.id='studio-library-button';launcher.title='浏览并切换本地电路库与远端 Virtuoso / SSH 电路库';toolbar.append(launcher);
  const entry=el('section',undefined,'cg-library-entry');
  entry.append(el('strong','项目与电路库'),el('p',remoteLibrary?'区分本地内置库与远端 Virtuoso / SSH 服务器库':'Project → 顶层原理图 → 双击下钻子模块'));
  if(remoteLibrary){
    const row=el('div',undefined,'cg-library-entry-actions');
    row.append(button('本地电路库',()=>show({tab:'local'})),button('远端服务器库',()=>show({tab:'remote'})));
    entry.append(row);
  }else{
    entry.append(button('打开 Library Manager',()=>show()));
  }
  libraryPane?.prepend(entry);
  let activeScope='local';
  let data=[],errors=[],loaded=false,busy=false,loading=false,request=null,disposed=false;
  let previewValue=null,previewRequest=null;
  let selected={library:null,cell:null,view:null},selectionKey='';
  let usingLiveCatalog=false,liveBaseCommit=null,liveCapabilities=null,publishedFallback=null;
  let crudMode=null,crudBusy=false,crudError='',crudForm={};
  let deletePreview=null,deletePreviewLoading=false,deletePreviewError='',deletePreviewSeq=0;
  const isDeleteMode=mode=>mode==='delete_library'||mode==='delete_cell'||mode==='delete_view';
  const bridgeConnected=()=>bridge?.getState?.()?.connected===true;
  const remoteConnected=()=>Boolean(remoteLibrary?.isConnected?.());

  // Remote Library Manager state (Virtuoso cds.lib + SSH directory browser)
  const remoteState={
    hosts:[],
    hostsLoaded:false,
    hostsLoading:false,
    selectedHost:'',
    path:'~',
    cwd:'',
    parent:null,
    entries:[],
    cdsLibraries:[],
    virtuosoContext:null,
    selectedEntryPath:'',
    filter:'',
    includeMaestro:true,
    preserveRnl:true,
    exportSubcktMode:'auto',
    maestroView:'',
    busy:false,
    busyMessage:'',
    error:'',
    truncated:false,
  };
  const options=(node,items,current,label)=>{node.replaceChildren(...items.map(item=>{const text=label(item),opt=new Option(text,item.id);opt.title=text;return opt;}));node.value=items.some(item=>item.id===current)?current:items[0]?.id||'';node.disabled=busy||loading||crudBusy||!items.length;};
  function populateCells(library,current){
    if(!library||!library.cells.length){cells.replaceChildren();cells.value='';cells.disabled=true;return null;}
    const h=classifyLibraryHierarchy(library);
    const hasHierarchy=h.submodules.length>0;
    const makeOpt=(cell,tag='')=>{
      const count=h.fileCountById.get(cell.id)||0;
      const suffix=hasHierarchy&&tag?(count>1?` (${tag} · ${count} 文件)`:` (${tag})`):'';
      const opt=new Option(cell.name+suffix,cell.id);
      opt.title=cell.name+(suffix||'');
      return opt;
    };
    if(!hasHierarchy){
      const ordered=[...h.topLevel,...h.testbenches,...h.submodules];
      cells.replaceChildren(...ordered.map(c=>makeOpt(c)));
    }else{
      const groups=[];
      const addGroup=(label,items,tag)=>{
        if(!items.length)return;
        const g=document.createElement('optgroup');
        g.label=label;
        for(const item of items)g.append(makeOpt(item,tag));
        groups.push(g);
      };
      addGroup('★ 项目顶层（推荐 · 完整层级入口）',h.topLevel,'顶层');
      addGroup('其他测试台 (Testbench)',h.testbenches,'测试台');
      addGroup('内部子模块（可从顶层原理图双击下钻）',h.submodules,'');
      cells.replaceChildren(...groups);
    }
    const allIds=new Set(library.cells.map(c=>c.id));
    cells.value=current&&allIds.has(current)?current:(h.primary?.id||library.cells[0]?.id||'');
    cells.disabled=busy||loading||crudBusy||!library.cells.length;
    return h;
  }
  function selection(){
    const displayLibs=prepareLocalLibraries(data,{includeArchived:archiveToggle.checked||Boolean(search.value.trim()),includeBuiltinReference:typeof onReference==='function'});
    const library=displayLibs.find(x=>x.id===libraries.value)||data.find(x=>x.id===libraries.value);
    const cell=library?.cells.find(x=>x.id===cells.value);
    const cellViews=displayViewsForCell(cell,{library,libraries:displayLibs});
    const view=cellViews.find(x=>x.id===views.value);
    return {library,cell,view};
  }
  function liveViewClient(value){
    const base=new URL('https://circuitgit.local/library-files/');
    return createLibraryClient({
      baseURL:base,
      fetcher:async(url,{signal}={})=>{
        if(signal?.aborted)throw new DOMException('已取消','AbortError');
        const requested=new URL(url);
        if(requested.origin!==base.origin||!requested.pathname.startsWith(base.pathname))throw Error('本机文件请求越界。');
        const path=decodeURIComponent(requested.pathname.slice(base.pathname.length));
        const file=await bridge.request('read_file',{library_id:value.library.id,cell_id:value.cell.id,path});
        if(file.path!==path||typeof(file.text??file.content)!=='string')throw Error('节点返回的视图文件身份无效。');
        return new Response(file.text??file.content,{status:200,headers:{'Content-Type':'text/plain;charset=utf-8'}});
      },
    });
  }
  const isWritableLibrary=lib=>Boolean(lib&&lib.origin==='working');
  const writableLibraries=()=>data.filter(isWritableLibrary);
  async function loadViewForValue(value,viewOverride,{signal}={}){
    const crossLibraryVirtual=Boolean(value.view?.virtualVerilogA&&value.view?.sourceLibraryId&&value.view.sourceLibraryId!==value.library?.id);
    const isLiveLib=value?.library?.origin==='working'||(usingLiveCatalog&&value?.library?.origin!=='published');
    if(usingLiveCatalog&&bridgeConnected()&&isLiveLib&&!crossLibraryVirtual){
      if(viewOverride.kind==='rnl'&&!viewOverride.virtualSymbol&&viewOverride.entry===value.view.entry){
        const bundle=await bridge.request('read_design',{library_id:value.library.id,cell_id:value.cell.id,
          view_id:viewOverride.id});
        const {sources,manifest}=bundle;
        if(signal?.aborted)throw new DOMException('已取消','AbortError');
        if(manifest?.schema!=='rnl.design.v1'||manifest.entry!==viewOverride.entry)throw Error('电路引用清单不匹配，请升级连接器并刷新。');
        const client=createLibraryClient({baseURL:'https://circuitgit.local/',fetcher:async url=>{
          const path=decodeURIComponent(url.pathname.slice(1));
          if(!Object.hasOwn(sources,path))throw Error('缺少依赖 '+path);
          return new Response(sources[path]);
        }});
        const loaded=await client.loadView({...viewOverride,files:Object.keys(sources),aliases:manifest.aliases},{signal});
        const {workspace_id,workspace_revision,base_commit,branch,root}=bundle;
        const disk=workspace_id?{ref:{...root,workspace_id,workspace_revision,base_commit,branch,design_sha256:manifest.design_sha256},
          manifest,queue:Promise.resolve(),saving:0}:null;
        return {...loaded,owners:bundle.owners,manifest,branch,base_commit,disk};
      }
      return liveViewClient(value).loadView(viewOverride,{signal});
    }
    return client.loadView(viewOverride,{signal});
  }
  async function loadDeletePreview(mode,target){
    const seq=++deletePreviewSeq;
    deletePreview=null;deletePreviewError='';deletePreviewLoading=true;
    renderCrud(selection());
    const scope=mode==='delete_library'?'library':mode==='delete_cell'?'cell':'view';
    const reqArgs={scope,library_id:target.library_id};
    if(scope!=='library')reqArgs.cell_id=target.cell_id;
    if(scope==='view')reqArgs.view_id=target.view_id;
    try{
      const res=await bridge.request('delete_preview',reqArgs);
      if(seq!==deletePreviewSeq||disposed||crudMode!==mode)return;
      deletePreview=res;
    }catch(error){
      if(seq!==deletePreviewSeq||disposed||crudMode!==mode)return;
      deletePreviewError=error?.message||String(error);
    }finally{
      if(seq===deletePreviewSeq&&!disposed){
        deletePreviewLoading=false;
        renderCrud(selection());
      }
    }
  }
  function openCrud(mode){
    if(busy||loading||crudBusy)return;
    deletePreviewSeq++;deletePreview=null;deletePreviewError='';deletePreviewLoading=false;
    if(crudMode===mode){crudMode=null;crudError='';renderCrud();return;}
    const exact=selection();
    const wLibs=writableLibraries();
    const exactWritable=isWritableLibrary(exact.library);
    crudMode=mode;crudError='';
    if(mode==='create_library'){
      crudForm={library_id:'',name:'',description:''};
    }else if(mode==='create_cell'){
      if(!wLibs.length){crudMode=null;return;}
      crudForm={library_id:(exactWritable?exact.library.id:wLibs[0].id)||'',cell_id:'',name:'',kind:'circuit',description:'',autoOpen:true};
    }else if(mode==='clone_cell'){
      if(!exact.cell||!exactWritable||exact.cell.builtinReference){crudMode=null;return;}
      crudForm={source_library_id:exact.library.id,source_cell_id:exact.cell.id,library_id:exact.library.id,cell_id:exact.cell.id+'_v2',name:'',autoOpen:true};
    }else if(mode==='create_view'){
      if(!exact.cell||!exactWritable||exact.cell.builtinReference){crudMode=null;return;}
      const choices=availableViewTypesForCell(exact.cell);
      const firstOpen=choices.find(c=>!c.exists);
      if(!firstOpen){crudMode=null;return;}
      crudForm={library_id:exact.library.id,cell_id:exact.cell.id,view_id:firstOpen.id,label:'',filename:'',level:'',autoOpen:true};
    }else if(mode==='delete_library'){
      if(!exact.library||!exactWritable){crudMode=null;return;}
      crudForm={library_id:exact.library.id,library_name:formatLibraryName(exact.library),acknowledged:false};
      void loadDeletePreview(mode,crudForm);
      return;
    }else if(mode==='delete_cell'){
      if(!exact.cell||!exactWritable||exact.cell.builtinReference){crudMode=null;return;}
      crudForm={library_id:exact.library.id,library_name:formatLibraryName(exact.library),cell_id:exact.cell.id,cell_name:exact.cell.name||exact.cell.id,acknowledged:false};
      void loadDeletePreview(mode,crudForm);
      return;
    }else if(mode==='delete_view'){
      if(!exact.cell||!exactWritable||exact.cell.builtinReference||!isManifestView(exact.cell,exact.view)){crudMode=null;return;}
      crudForm={library_id:exact.library.id,library_name:formatLibraryName(exact.library),cell_id:exact.cell.id,cell_name:exact.cell.name||exact.cell.id,view_id:exact.view.id,view_label:formatViewLabel(exact.view),acknowledged:false};
      void loadDeletePreview(mode,crudForm);
      return;
    }
    renderCrud();
  }
  function fieldInput(labelText,key,{placeholder='',disabled=false}={}){
    const wrap=el('label'),input=el('input');
    wrap.append(el('span',labelText));
    input.type='text';input.value=crudForm[key]??'';input.placeholder=placeholder;input.disabled=crudBusy||disabled;
    input.setAttribute('aria-label',labelText);
    input.oninput=()=>{crudForm[key]=input.value;};
    wrap.append(input);
    return {wrap,input};
  }
  function renderCrud(exact=selection()){
    crudBar.replaceChildren();
    crudDrawer.replaceChildren();
    if(!bridge){crudBar.hidden=true;crudDrawer.hidden=true;return;}
    crudBar.hidden=false;
    const connected=bridgeConnected();
    if(!connected){
      crudDrawer.hidden=true;
      if(remoteConnected()){
        crudBar.append(el('span','本机 SpiceOwl Connector 已连接；远端 Virtuoso / SSH 电路库请在上方「远端服务器库」中直接浏览。','cg-library-crud-hint'));
        const goRemote=button('打开远端服务器库 →',()=>setActiveScope('remote'));
        goRemote.disabled=busy||loading||crudBusy;
        crudBar.append(goRemote);
        return;
      }
      crudBar.append(el('span','连接本机工作台后可直接新建本地电路库、单元与视图，或浏览远端 Virtuoso 服务器库。','cg-library-crud-hint'));
      if(typeof onConnect==='function'){
        const connectBtn=button('连接本机',()=>void onConnect());
        connectBtn.disabled=busy||loading||crudBusy;
        crudBar.append(connectBtn);
      }
      return;
    }
    const execOps=new Set(liveCapabilities?.execute_operations||liveCapabilities?.operations||[]);
    const canExec=op=>!liveCapabilities||execOps.has(op);
    const wLibs=writableLibraries();
    const exactWritable=isWritableLibrary(exact.library);
    const viewChoices=exact.cell?availableViewTypesForCell(exact.cell):[];
    const hasMissingView=viewChoices.some(v=>!v.exists);
    const addBtn=(mode,text,disabled,title='')=>{
      const btn=button(text,()=>openCrud(mode));
      btn.classList.toggle('is-active',crudMode===mode);
      btn.disabled=busy||loading||crudBusy||disabled;
      if(title)btn.title=title;
      crudBar.append(btn);
    };
    addBtn('create_library','+ 新建电路库',!canExec('create_library'));
    addBtn('create_cell','+ 新建单元',!canExec('create_cell')||!wLibs.length,!wLibs.length?'请先新建一个本机电路库':'');
    addBtn('clone_cell','克隆单元',!canExec('clone_cell')||!exact.cell||!exactWritable||Boolean(exact.cell?.builtinReference),exact.cell&&(!exactWritable||exact.cell?.builtinReference)?'内置只读示例不可直接克隆，请先选择本机自建库单元':'');
    addBtn('create_view','+ 新建视图',!canExec('create_view')||!exact.cell||!exactWritable||Boolean(exact.cell?.builtinReference)||!hasMissingView,exact.cell&&(!exactWritable||exact.cell?.builtinReference)?'内置只读示例不可新增视图，请先选择本机自建库单元':'');
    crudBar.append(el('span',undefined,'cg-library-crud-sep'));
    const addDangerBtn=(mode,text,disabled,title='')=>{
      const btn=button(text,()=>openCrud(mode));
      btn.classList.add('cg-library-crud-danger');
      btn.classList.toggle('is-active',crudMode===mode);
      btn.disabled=busy||loading||crudBusy||disabled;
      if(title)btn.title=title;
      crudBar.append(btn);
    };
    const isRealView=isManifestView(exact.cell,exact.view);
    addDangerBtn('delete_view','删除视图',!canExec('delete_view')||!exact.cell||!exactWritable||Boolean(exact.cell?.builtinReference)||!isRealView,!exactWritable||exact.cell?.builtinReference?'内置只读示例不可删除':!isRealView?'请选择真实存在的视图（内嵌/虚拟视图需编辑源码）':'');
    addDangerBtn('delete_cell','删除单元',!canExec('delete_cell')||!exact.cell||!exactWritable||Boolean(exact.cell?.builtinReference),exact.cell&&(!exactWritable||exact.cell?.builtinReference)?'内置只读示例不可删除':'');
    addDangerBtn('delete_library','删除电路库',!canExec('delete_library')||!exact.library||!exactWritable,exact.library&&!exactWritable?'内置只读示例库不可删除':'');
    if(!wLibs.length){
      crudBar.append(el('span','本机尚无自建库，先点「+ 新建电路库」创建（内置示例库仍可直接打开）。','cg-library-crud-hint'));
    }else if(exact.library&&!exactWritable){
      crudBar.append(el('span','当前选中内置只读示例；切换本机自建库可克隆、新建或删除。','cg-library-crud-hint'));
    }
    if(crudMode==='create_cell'&&!wLibs.length)crudMode=null;
    if(crudMode==='clone_cell'&&(!exact.cell||!exactWritable||exact.cell.builtinReference||exact.library?.id!==crudForm.source_library_id||exact.cell?.id!==crudForm.source_cell_id)){
      if(exact.cell&&exactWritable&&!exact.cell.builtinReference)crudForm={...crudForm,source_library_id:exact.library.id,source_cell_id:exact.cell.id,library_id:exact.library.id,cell_id:exact.cell.id+'_v2'};
      else crudMode=null;
    }
    if(crudMode==='create_view'){
      if(!exact.cell||!exactWritable||exact.cell.builtinReference||!hasMissingView)crudMode=null;
      else if(exact.library?.id!==crudForm.library_id||exact.cell?.id!==crudForm.cell_id){
        const firstOpen=viewChoices.find(c=>!c.exists);
        crudForm={...crudForm,library_id:exact.library.id,cell_id:exact.cell.id,view_id:firstOpen?.id||''};
      }
    }
    if(isDeleteMode(crudMode)){
      const targetMismatch=
        (crudMode==='delete_library'&&(!exact.library||!exactWritable||exact.library.id!==crudForm.library_id))||
        (crudMode==='delete_cell'&&(!exact.cell||!exactWritable||exact.cell.builtinReference||exact.library?.id!==crudForm.library_id||exact.cell.id!==crudForm.cell_id))||
        (crudMode==='delete_view'&&(!exact.cell||!exactWritable||exact.cell.builtinReference||!isRealView||exact.library?.id!==crudForm.library_id||exact.cell.id!==crudForm.cell_id||exact.view.id!==crudForm.view_id));
      if(targetMismatch){
        crudMode=null;deletePreview=null;deletePreviewError='';deletePreviewLoading=false;deletePreviewSeq++;
      }
    }
    crudDrawer.classList.toggle('is-danger',isDeleteMode(crudMode));
    if(!crudMode){crudDrawer.hidden=true;return;}
    crudDrawer.hidden=false;
    const headRow=el('div',undefined,'cg-library-crud-head');
    const titles={create_library:'新建电路库 (New Library)',create_cell:'新建单元 (New Cell)',clone_cell:'克隆单元 (Clone Cell)',create_view:'新建视图 (New View)',delete_library:'删除电路库 (Delete Library)',delete_cell:'删除单元 (Delete Cell)',delete_view:'删除视图 (Delete View)'};
    headRow.append(el('strong',titles[crudMode]));
    const cancelTop=button('取消',()=>{crudMode=null;crudError='';deletePreview=null;deletePreviewError='';deletePreviewLoading=false;deletePreviewSeq++;renderCrud();});cancelTop.disabled=crudBusy;
    headRow.append(cancelTop);
    crudDrawer.append(headRow);
    if(isDeleteMode(crudMode)){
      const targetDesc=crudMode==='delete_library'
        ?`目标电路库：${crudForm.library_name} (${crudForm.library_id})`
        :crudMode==='delete_cell'
          ?`目标单元：${crudForm.library_name} / ${crudForm.cell_name} (${crudForm.library_id}/${crudForm.cell_id})`
          :`目标视图：${crudForm.library_name} / ${crudForm.cell_name} / ${crudForm.view_label} (${crudForm.library_id}/${crudForm.cell_id}/${crudForm.view_id})`;
      crudDrawer.append(el('p',targetDesc,'cg-library-crud-hint'));
      const reasonLabels={manifest_file:'清单引用',netlist_include:'网表 include',subckt_instance:'子电路实例化'};
      const hasDeps=(deletePreview?.total_dependents||0)>0;
      const warnBox=el('div',undefined,'cg-library-crud-warning'+(hasDeps?' has-deps':''));
      if(deletePreviewLoading){
        warnBox.append(el('strong','正在扫描工作区内的跨单元引用依赖…'));
      }else if(deletePreviewError){
        warnBox.classList.add('has-deps');
        warnBox.append(el('strong','⚠ 无法完成依赖扫描：'+deletePreviewError),el('p','遵循 Virtuoso Library Manager 管理方式：系统不对未检测到的依赖关系损坏负责；请确认影响后再继续。'));
        const retryBtn=button('重试扫描',()=>void loadDeletePreview(crudMode,crudForm));
        retryBtn.disabled=crudBusy;
        warnBox.append(retryBtn);
      }else if(deletePreview){
        warnBox.append(el('strong',hasDeps?`⚠ 检测到 ${deletePreview.total_dependents} 处跨单元引用依赖（Virtuoso 仅警告策略）`:'Virtuoso 依赖警告说明'));
        if(hasDeps&&Array.isArray(deletePreview.dependents)){
          const list=el('ul',undefined,'cg-library-crud-dep-list');
          const shown=deletePreview.dependents.slice(0,12);
          for(const dep of shown){
            const reasons=(dep.reasons||[]).map(r=>reasonLabels[r]||r).join('、');
            const matched=(dep.matched||[]).slice(0,2).join(', ');
            list.append(el('li',`${dep.library_id} / ${dep.cell_id} [${dep.view_id}] · ${reasons}${matched?` (${matched})`:''}`));
          }
          if(deletePreview.total_dependents>shown.length){
            list.append(el('li',`… 以及其余 ${deletePreview.total_dependents-shown.length} 处引用`));
          }
          warnBox.append(list);
        }
        warnBox.append(el('p',deletePreview.warning));
      }
      crudDrawer.append(warnBox);
      if(deletePreview){
        const metaParts=[];
        if(crudMode==='delete_library'&&Number.isFinite(deletePreview.affected_cells_count)){
          metaParts.push(`包含 ${deletePreview.affected_cells_count} 个单元`);
        }
        const delFiles=Array.isArray(deletePreview.files_to_delete)?deletePreview.files_to_delete:[];
        metaParts.push(`将移除 ${delFiles.length} 个已追踪文件`);
        const keptFiles=Array.isArray(deletePreview.preserved_shared_files)?deletePreview.preserved_shared_files:[];
        if(keptFiles.length)metaParts.push(`保留 ${keptFiles.length} 个与其他视图共享的文件`);
        crudDrawer.append(el('p',metaParts.join(' · '),'cg-library-crud-hint'));
        if(delFiles.length){
          const fileBox=el('div',undefined,'cg-library-crud-files');
          fileBox.textContent=delFiles.slice(0,8).join('\n')+(delFiles.length>8?`\n… 以及其余 ${delFiles.length-8} 个文件`:'');
          crudDrawer.append(fileBox);
        }
      }
      if(crudError)crudDrawer.append(el('p',crudError,'cg-library-crud-error'));
      const actionsRow=el('div',undefined,'cg-library-crud-actions');
      const needsAck=crudMode==='delete_library'||hasDeps||Boolean(deletePreviewError);
      if(needsAck){
        const ackLabel=el('label',undefined,'cg-library-crud-check'),ackChk=document.createElement('input');
        ackChk.type='checkbox';ackChk.checked=Boolean(crudForm.acknowledged);ackChk.disabled=crudBusy||deletePreviewLoading;
        ackChk.onchange=()=>{crudForm.acknowledged=ackChk.checked;renderCrud(selection());};
        ackLabel.append(ackChk,document.createTextNode('我已知晓删除后果，且系统不对其他单元的依赖关系损坏负责'));
        actionsRow.append(ackLabel);
      }else{
        actionsRow.append(el('span','删除将提交至当前本地 Git 分支（可通过 Git 历史恢复）。','cg-library-crud-hint'));
      }
      const submitBtn=el('button',crudBusy?'删除中…':'确认删除并提交','cg-library-crud-submit is-danger');
      submitBtn.type='submit';submitBtn.disabled=crudBusy||deletePreviewLoading||(needsAck&&!crudForm.acknowledged);
      actionsRow.append(submitBtn);
      crudDrawer.append(actionsRow);
      crudDrawer.onsubmit=event=>{event.preventDefault();void submitCrud();};
      return;
    }
    const grid=el('div',undefined,'cg-library-crud-grid');
    if(crudMode==='create_library'){
      grid.append(
        fieldInput('电路库 ID *','library_id',{placeholder:'如 my-analog-lib'}).wrap,
        fieldInput('显示名称','name',{placeholder:'可选，默认同 ID'}).wrap,
        fieldInput('说明','description',{placeholder:'可选描述'}).wrap,
      );
    }else if(crudMode==='create_cell'){
      const libWrap=el('label'),libSel=el('select');
      libWrap.append(el('span','所属电路库 *'));
      for(const lib of wLibs)libSel.add(new Option(`${formatLibraryName(lib)} (${lib.id})`,lib.id));
      libSel.value=wLibs.some(l=>l.id===crudForm.library_id)?crudForm.library_id:(wLibs[0]?.id||'');
      crudForm.library_id=libSel.value;libSel.disabled=crudBusy;
      libSel.onchange=()=>{crudForm.library_id=libSel.value;};
      libWrap.append(libSel);
      const kindWrap=el('label'),kindSel=el('select');
      kindWrap.append(el('span','单元类型'));
      kindSel.add(new Option('电路单元 (circuit)','circuit'));
      kindSel.add(new Option('测试台 (testbench)','testbench'));
      kindSel.value=crudForm.kind||'circuit';kindSel.disabled=crudBusy;
      kindSel.onchange=()=>{crudForm.kind=kindSel.value;};
      kindWrap.append(kindSel);
      grid.append(
        libWrap,
        fieldInput('单元 ID *','cell_id',{placeholder:'如 ota_two_stage'}).wrap,
        fieldInput('显示名称','name',{placeholder:'可选，默认同 ID'}).wrap,
        kindWrap,
        fieldInput('说明','description',{placeholder:'可选描述'}).wrap,
      );
    }else if(crudMode==='clone_cell'){
      const srcWrap=el('label'),srcInput=el('input');
      srcWrap.append(el('span','源单元'));
      srcInput.type='text';srcInput.value=`${crudForm.source_library_id} / ${crudForm.source_cell_id}`;srcInput.readOnly=true;srcInput.disabled=true;
      srcWrap.append(srcInput);
      const libWrap=el('label'),libSel=el('select');
      libWrap.append(el('span','目标电路库 *'));
      for(const lib of wLibs)libSel.add(new Option(`${formatLibraryName(lib)} (${lib.id})`,lib.id));
      libSel.value=wLibs.some(l=>l.id===crudForm.library_id)?crudForm.library_id:crudForm.source_library_id;
      crudForm.library_id=libSel.value;libSel.disabled=crudBusy;
      libSel.onchange=()=>{crudForm.library_id=libSel.value;};
      libWrap.append(libSel);
      grid.append(
        srcWrap,
        libWrap,
        fieldInput('新单元 ID *','cell_id',{placeholder:`${crudForm.source_cell_id}_v2`}).wrap,
        fieldInput('显示名称','name',{placeholder:'可选，默认同新 ID'}).wrap,
      );
    }else if(crudMode==='create_view'){
      const targetWrap=el('label'),targetInput=el('input');
      targetWrap.append(el('span','目标单元'));
      targetInput.type='text';targetInput.value=`${exact.library.id} / ${exact.cell.id}`;targetInput.readOnly=true;targetInput.disabled=true;
      targetWrap.append(targetInput);
      const viewWrap=el('label'),viewSel=el('select');
      viewWrap.append(el('span','视图类型 *'));
      for(const spec of viewChoices){
        const opt=new Option(spec.exists?`${spec.label}（已存在）`:spec.label,spec.id);
        opt.disabled=spec.exists;
        viewSel.add(opt);
      }
      const chosenSpec=viewChoices.find(c=>c.id===crudForm.view_id&&!c.exists)||viewChoices.find(c=>!c.exists);
      crudForm.view_id=chosenSpec?.id||'';
      viewSel.value=crudForm.view_id;viewSel.disabled=crudBusy;
      viewSel.onchange=()=>{crudForm.view_id=viewSel.value;renderCrud(selection());};
      viewWrap.append(viewSel);
      grid.append(
        targetWrap,
        viewWrap,
        fieldInput('显示标签','label',{placeholder:chosenSpec?.defaultLabel||'可选'}).wrap,
        fieldInput('文件名','filename',{placeholder:chosenSpec?chosenSpec.defaultFilename(exact.cell.id):'可选'}).wrap,
      );
      if(chosenSpec?.kind==='rnl'){
        grid.append(fieldInput('原生层级 (RNL level)','level',{placeholder:'可选，如 @top 或子电路名'}).wrap);
      }
    }
    crudDrawer.append(grid);
    if(crudError)crudDrawer.append(el('p',crudError,'cg-library-crud-error'));
    const actionsRow=el('div',undefined,'cg-library-crud-actions');
    if(crudMode!=='create_library'){
      const chkLabel=el('label',undefined,'cg-library-crud-check'),chk=document.createElement('input');
      chk.type='checkbox';chk.checked=crudForm.autoOpen!==false;chk.disabled=crudBusy;
      chk.onchange=()=>{crudForm.autoOpen=chk.checked;};
      chkLabel.append(chk,document.createTextNode(crudMode==='create_cell'?'创建后立即打开原理图':'创建后立即打开视图'));
      actionsRow.append(chkLabel);
    }else{
      actionsRow.append(el('span','创建后写入工作树，可在版本管理中选择文件提交。','cg-library-crud-hint'));
    }
    const submitBtn=el('button',crudBusy?'写入中…':'创建并保存','cg-library-crud-submit');
    submitBtn.type='submit';submitBtn.disabled=crudBusy;
    actionsRow.append(submitBtn);
    crudDrawer.append(actionsRow);
    crudDrawer.onsubmit=event=>{event.preventDefault();void submitCrud();};
  }
  async function submitCrud(){
    if(crudBusy||!crudMode||!bridgeConnected())return;
    const mode=crudMode;
    crudError='';
    let operation=mode,args=null,targetLib='',targetCell='',targetView='',autoOpen=crudForm.autoOpen!==false;
    try{
      if(mode==='create_library'){
        targetLib=String(crudForm.library_id||'').trim();
        if(!targetLib)throw Error('请填写电路库 ID。');
      }else if(mode==='create_cell'){
        targetLib=String(crudForm.library_id||'').trim();
        targetCell=String(crudForm.cell_id||'').trim();
        if(!targetLib||!targetCell)throw Error('请选择电路库并填写单元 ID。');
        targetView='schematic';
      }else if(mode==='clone_cell'){
        targetLib=String(crudForm.library_id||'').trim();
        targetCell=String(crudForm.cell_id||'').trim();
        if(!targetLib||!targetCell)throw Error('请选择目标电路库并填写新单元 ID。');
      }else if(mode==='create_view'){
        targetLib=String(crudForm.library_id||'').trim();
        targetCell=String(crudForm.cell_id||'').trim();
        targetView=String(crudForm.view_id||'').trim();
        buildCreateViewArgs({libraryId:targetLib,cellId:targetCell,viewId:targetView,baseCommit:'0'.repeat(40),label:crudForm.label,filename:crudForm.filename,level:crudForm.level});
      }else if(isDeleteMode(mode)){
        const scope=mode==='delete_library'?'library':mode==='delete_cell'?'cell':'view';
        targetLib=String(crudForm.library_id||'').trim();
        targetCell=String(crudForm.cell_id||'').trim();
        targetView=String(crudForm.view_id||'').trim();
        buildDeleteArgs({scope,libraryId:targetLib,cellId:targetCell,viewId:targetView,baseCommit:'0'.repeat(40)});
        autoOpen=false;
      }
      crudBusy=true;render();
      const freshCat=await bridge.request('catalog',{});
      const baseCommit=freshCat?.base_commit;
      if(!baseCommit)throw Error('未能获取当前 Git 基线提交，请刷新目录后重试。');
      if(mode==='create_library'){
        args={library_id:targetLib,name:String(crudForm.name||'').trim()||targetLib,description:String(crudForm.description||'').trim(),base_commit:baseCommit};
      }else if(mode==='create_cell'){
        args={library_id:targetLib,cell_id:targetCell,kind:crudForm.kind||'circuit',base_commit:baseCommit};
        const nm=String(crudForm.name||'').trim(),desc=String(crudForm.description||'').trim();
        if(nm)args.name=nm;
        if(desc)args.description=desc;
      }else if(mode==='clone_cell'){
        args={source_library_id:crudForm.source_library_id,source_cell_id:crudForm.source_cell_id,library_id:targetLib,cell_id:targetCell,base_commit:baseCommit};
        const nm=String(crudForm.name||'').trim();
        if(nm)args.name=nm;
      }else if(mode==='create_view'){
        args=buildCreateViewArgs({libraryId:targetLib,cellId:targetCell,viewId:targetView,baseCommit,label:crudForm.label,filename:crudForm.filename,level:crudForm.level});
      }else if(isDeleteMode(mode)){
        const scope=mode==='delete_library'?'library':mode==='delete_cell'?'cell':'view';
        args=buildDeleteArgs({scope,libraryId:targetLib,cellId:targetCell,viewId:targetView,baseCommit}).args;
      }
      const key='lm-'+operation+'-'+(globalThis.crypto?.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)));
      Object.assign(args,{workspace_id:freshCat.workspace_id,workspace_revision:freshCat.workspace_revision,branch:freshCat.branch});
      const result=await bridge.request('execute',{operation,args,idempotency_key:key});
      crudMode=null;crudError='';crudBusy=false;deletePreview=null;deletePreviewError='';deletePreviewLoading=false;deletePreviewSeq++;
      if(isDeleteMode(mode))hidePreview();
      await load({force:true});
      if(operation==='delete_library')selected={library:null,cell:null,view:null};
      else if(operation==='delete_cell')selected={library:targetLib||null,cell:null,view:null};
      else if(operation==='delete_view')selected={library:targetLib||null,cell:targetCell||null,view:null};
      else selected={library:targetLib||selected.library,cell:targetCell||null,view:targetView||null};
      render();
      onMutated?.({operation,result,args});
      const depNote=result?.total_dependents>0?`（提示：另有 ${result.total_dependents} 处跨单元引用未自动修改）`:'';
      const msg=operation==='create_library'?`已创建电路库 ${targetLib}。`:operation==='create_cell'?`已在 ${targetLib} 创建单元 ${targetCell}。`:operation==='clone_cell'?`已克隆单元到 ${targetLib}/${targetCell}。`:operation==='create_view'?`已在 ${targetLib}/${targetCell} 创建视图 ${targetView}。`:operation==='delete_library'?`已删除电路库 ${targetLib}${depNote}。`:operation==='delete_cell'?`已从 ${targetLib} 删除单元 ${targetCell}${depNote}。`:`已从 ${targetLib}/${targetCell} 删除视图 ${targetView}${depNote}。`;
      notify(msg);
      if(autoOpen&&operation!=='create_library'){
        const opened=selection();
        if(opened.view)await openValue(opened,{closeDialog:true});
      }
    }catch(error){
      crudError=error?.message||String(error);
      notify(crudError,{kind:'error'});
    }finally{
      crudBusy=false;
      if(!disposed)render();
    }
  }
  function syncScopeTabs(){
    const isRemote=activeScope==='remote'&&Boolean(remoteLibrary);
    localPane.hidden=isRemote;
    remotePane.hidden=!isRemote;
    localTabBtn.classList.toggle('is-active',!isRemote);
    localTabBtn.setAttribute('aria-selected',String(!isRemote));
    remoteTabBtn.classList.toggle('is-active',isRemote);
    remoteTabBtn.setAttribute('aria-selected',String(isRemote));
    if(remoteLibrary){
      const conn=remoteConnected();
      remoteTabBadge.textContent=conn?'已连接':'未连接';
      remoteTabBadge.classList.toggle('is-offline',!conn);
    }
  }
  function setActiveScope(nextScope){
    const target=nextScope==='remote'&&remoteLibrary?'remote':'local';
    if(activeScope===target){
      syncScopeTabs();
      if(target==='remote')renderRemotePane();
      return;
    }
    activeScope=target;
    syncScopeTabs();
    if(target==='remote'){
      renderRemotePane();
      if(remoteConnected()&&!remoteState.hostsLoaded&&!remoteState.hostsLoading){
        void loadRemoteHosts({autoBrowse:true});
      }else if(remoteConnected()&&remoteState.selectedHost&&!remoteState.cwd&&!remoteState.busy){
        void browseRemote(remoteState.path||'~');
      }
    }else{
      render();
      if(!loaded||(bridgeConnected()&&!usingLiveCatalog))void load();
    }
  }
  localTabBtn.onclick=()=>setActiveScope('local');
  remoteTabBtn.onclick=()=>setActiveScope('remote');

  async function loadRemoteHosts({autoBrowse=false}={}){
    if(!remoteLibrary||!remoteConnected()||remoteState.hostsLoading||disposed)return;
    remoteState.hostsLoading=true;
    remoteState.error='';
    renderRemotePane();
    try{
      const rows=await remoteLibrary.listHosts();
      if(disposed)return;
      remoteState.hosts=Array.isArray(rows)?rows:[];
      remoteState.hostsLoaded=true;
      if(!remoteState.selectedHost&&remoteState.hosts.length){
        remoteState.selectedHost=remoteState.hosts[0].value;
      }
      if(autoBrowse&&remoteState.selectedHost&&!remoteState.cwd){
        remoteState.hostsLoading=false;
        await browseRemote(remoteState.path||'~');
        return;
      }
    }catch(error){
      if(!disposed)remoteState.error=error?.message||String(error);
    }finally{
      remoteState.hostsLoading=false;
      if(!disposed)renderRemotePane();
    }
  }

  function currentRemoteHostArgs(){
    const selectedObj=remoteState.hosts.find(h=>h.value===remoteState.selectedHost);
    if(selectedObj?.host_id)return {host_id:selectedObj.host_id,ssh_target:selectedObj.ssh_target||selectedObj.host_id};
    const raw=String(remoteState.selectedHost||'').trim();
    return raw?{ssh_target:raw}:{};
  }

  async function browseRemote(targetPath){
    if(!remoteLibrary||!remoteConnected()||remoteState.busy||disposed)return;
    const hostArgs=currentRemoteHostArgs();
    if(!hostArgs.host_id&&!hostArgs.ssh_target){
      remoteState.error='请先选择一台远端 EDA / SSH 服务器。';
      renderRemotePane();
      return;
    }
    remoteState.busy=true;
    remoteState.busyMessage='正在读取远端目录、cds.lib 与 Virtuoso 视图…';
    remoteState.error='';
    remoteState.selectedEntryPath='';
    renderRemotePane();
    try{
      const nextPath=String(targetPath??remoteState.path??'~').trim()||'~';
      const res=await remoteLibrary.browse({...hostArgs,path:nextPath});
      if(disposed)return;
      remoteState.cwd=res?.cwd||'';
      remoteState.path=remoteState.cwd||nextPath;
      remoteState.parent=res?.parent||null;
      remoteState.entries=Array.isArray(res?.entries)?res.entries:[];
      remoteState.cdsLibraries=Array.isArray(res?.cds_libraries)?res.cds_libraries:[];
      remoteState.virtuosoContext=(res?.virtuoso_context&&typeof res.virtuoso_context==='object')?res.virtuoso_context:null;
      const mviews=remoteState.virtuosoContext?.maestro_views||[];
      if(mviews.length){
        if(!mviews.some(m=>m.name===remoteState.maestroView))remoteState.maestroView=mviews[0].name;
      }else{
        remoteState.maestroView='';
      }
      remoteState.truncated=Boolean(res?.truncated);
    }catch(error){
      if(!disposed)remoteState.error=error?.message||String(error);
    }finally{
      remoteState.busy=false;
      remoteState.busyMessage='';
      if(!disposed)renderRemotePane();
    }
  }

  async function openRemoteSchematic(targetPath){
    if(!remoteLibrary||!remoteConnected()||remoteState.busy||disposed)return;
    const hostArgs=currentRemoteHostArgs();
    const target=String(targetPath||remoteState.virtuosoContext?.schematic_dir||remoteState.cwd||'').trim();
    if((!hostArgs.host_id&&!hostArgs.ssh_target)||!target){
      remoteState.error='请先选中或进入一个 Virtuoso schematic 视图目录。';
      renderRemotePane();
      return;
    }
    remoteState.busy=true;
    remoteState.busyMessage=remoteState.preserveRnl
      ?(remoteState.includeMaestro
        ?'正在远端导出 Virtuoso 原理图网表、保留 RNL 坐标并解析 Maestro 配置（约 6–15 秒）…'
        :'正在远端导出 Virtuoso 原理图网表并保留原图坐标与连线（RNL，约 6–15 秒）…')
      :'正在远端导出 Virtuoso schematic 网表…';
    remoteState.error='';
    renderRemotePane();
    try{
      const exportAsSubckt=remoteState.exportSubcktMode==='subckt'?true:(remoteState.exportSubcktMode==='top'?false:undefined);
      const res=await remoteLibrary.exportSchematic({
        ...hostArgs,
        path:target,
        include_maestro:Boolean(remoteState.includeMaestro),
        preserve_rnl:Boolean(remoteState.preserveRnl),
        ...(exportAsSubckt!==undefined?{export_as_subckt:exportAsSubckt}:{}),
        ...(remoteState.maestroView?{maestro_view:remoteState.maestroView}:{}),
        ...(remoteState.virtuosoContext?.cds_lib?{cds_lib:remoteState.virtuosoContext.cds_lib}:{}),
      });
      if(disposed)return;
      const sshLabel=hostArgs.ssh_target||hostArgs.host_id||'ssh';
      const fileName=res.file_name||(res.cell_name?`${res.cell_name}.scs`:'exported_schematic.scs');
      const projectName=res.lib_name||res.cell_name||fileName.replace(/\.[^.]+$/,'')||fileName;
      if(dialog.open)dialog.close();
      await remoteLibrary.onImportRemote?.({
        origin:'ssh',
        fromSchematic:true,
        sshTarget:sshLabel,
        libName:res.lib_name||'',
        cellName:res.cell_name||'',
        viewName:res.view_name||'schematic',
        remotePath:res.remote_path||target,
        remoteDir:res.remote_dir||'',
        cdsLib:res.cds_lib||'',
        projectName,
        entryPath:fileName,
        fileName,
        text:res.text,
        supportFiles:res.support_files||{},
        maestroApplied:Boolean(res.maestro_applied),
        maestroConfig:res.maestro_config||null,
        detectedMaestro:res.detected_maestro||[],
        wrappedAsSubckt:Boolean(res.wrapped_as_subckt),
        topTerminals:Array.isArray(res.top_terminals)?res.top_terminals:[],
        externalModelIncludes:Array.isArray(res.external_model_includes)?res.external_model_includes:[],
        verilogaText:typeof res.veriloga_text==='string'?res.veriloga_text:null,
        siblingViews:Array.isArray(res.sibling_views)?res.sibling_views:[],
        rnlApplied:Boolean(res.rnl_applied),
        rnlStats:res.rnl_stats||null,
        oaTool:res.oa_tool||null,
        warnings:Array.isArray(res.warnings)?res.warnings:[],
        skipped:[],
      });
    }catch(error){
      if(!disposed){
        remoteState.error=error?.message||String(error);
        notify(remoteState.error,{kind:'error'});
      }
    }finally{
      remoteState.busy=false;
      remoteState.busyMessage='';
      if(!disposed)renderRemotePane();
    }
  }

  async function openRemoteNetlist(filePath){
    if(!remoteLibrary||!remoteConnected()||remoteState.busy||disposed)return;
    const hostArgs=currentRemoteHostArgs();
    const target=String(filePath||remoteState.selectedEntryPath||'').trim();
    if((!hostArgs.host_id&&!hostArgs.ssh_target)||!target)return;
    remoteState.busy=true;
    remoteState.busyMessage='正在拉取远端网表及同目录相对 include 依赖…';
    remoteState.error='';
    renderRemotePane();
    try{
      const res=await remoteLibrary.importNetlist({
        ...hostArgs,
        path:target,
        include_dependencies:true,
      });
      if(disposed)return;
      const sshLabel=hostArgs.ssh_target||hostArgs.host_id||'ssh';
      const fileName=res.file_name||target.split('/').pop()||'remote_netlist.scs';
      const projectName=fileName.replace(/\.[^.]+$/,'')||fileName;
      if(dialog.open)dialog.close();
      await remoteLibrary.onImportRemote?.({
        origin:'ssh',
        fromSchematic:false,
        sshTarget:sshLabel,
        remotePath:res.remote_path||target,
        remoteDir:res.remote_dir||'',
        projectName,
        entryPath:fileName,
        fileName,
        text:res.text,
        supportFiles:res.support_files||{},
        rnlApplied:/@RNL\s*\(/.test(res.text||''),
        warnings:Array.isArray(res.warnings)?res.warnings:[],
        skipped:Array.isArray(res.skipped)?res.skipped:[],
      });
    }catch(error){
      if(!disposed){
        remoteState.error=error?.message||String(error);
        notify(remoteState.error,{kind:'error'});
      }
    }finally{
      remoteState.busy=false;
      remoteState.busyMessage='';
      if(!disposed)renderRemotePane();
    }
  }

  function renderRemotePane(){
    if(!remoteLibrary)return;
    remotePane.replaceChildren();
    if(!remoteConnected()){
      const card=el('div',undefined,'cg-library-remote-connect');
      card.append(
        el('strong','连接本机 SpiceOwl Connector 以浏览远端 Virtuoso / SSH 电路库'),
        el('p','连接后可像 Cadence Library Manager 一样直接浏览远端 EDA 服务器上的 cds.lib、Virtuoso Library / Cell / Schematic / Maestro 视图与 Spectre/SPICE 网表，并一键保留原图 RNL 坐标打开到 AInalog 画布。'),
      );
      const act=el('div',undefined,'cg-library-remote-connect-actions');
      const connBtn=button('连接本机 SpiceOwl Connector',()=>void remoteLibrary.onConnect?.());
      connBtn.className='is-primary';
      act.append(connBtn,button('返回本地电路库',()=>setActiveScope('local')));
      card.append(act);
      remotePane.append(card);
      return;
    }

    // 1. Server selector & path bar
    const hostBar=el('div',undefined,'cg-library-remote-bar');
    const hostSel=document.createElement('select');
    hostSel.className='cg-library-remote-host';
    hostSel.setAttribute('aria-label','选择远端 EDA 服务器');
    hostSel.disabled=remoteState.busy||remoteState.hostsLoading;
    if(!remoteState.hosts.length){
      hostSel.append(new Option(remoteState.hostsLoading?'读取服务器列表中…':'暂无已配置服务器',''));
    }else{
      for(const h of remoteState.hosts){
        hostSel.append(new Option(h.label||h.value,h.value));
      }
      hostSel.value=remoteState.hosts.some(h=>h.value===remoteState.selectedHost)?remoteState.selectedHost:remoteState.hosts[0].value;
      remoteState.selectedHost=hostSel.value;
    }
    hostSel.onchange=()=>{
      remoteState.selectedHost=hostSel.value;
      remoteState.path='~';
      remoteState.cwd='';
      remoteState.entries=[];
      remoteState.cdsLibraries=[];
      remoteState.virtuosoContext=null;
      void browseRemote('~');
    };
    const refreshHostsBtn=button(remoteState.hostsLoading?'刷新中…':'刷新服务器',()=>void loadRemoteHosts({autoBrowse:false}));
    refreshHostsBtn.disabled=remoteState.busy||remoteState.hostsLoading;
    hostBar.append(hostSel,refreshHostsBtn);
    if(typeof remoteLibrary.openSshSetup==='function'){
      const setupBtn=button('+ 配置 SSH',async()=>{
        try{
          const res=await remoteLibrary.openSshSetup({alias:remoteState.selectedHost||''});
          if(res?.updated)await loadRemoteHosts({autoBrowse:true});
        }catch(err){
          remoteState.error=err?.message||String(err);
          renderRemotePane();
        }
      });
      setupBtn.disabled=remoteState.busy;
      hostBar.append(setupBtn);
    }
    remotePane.append(hostBar);

    const pathBar=el('div',undefined,'cg-library-remote-bar');
    const upBtn=button('↑ 上级',()=>{if(remoteState.parent)void browseRemote(remoteState.parent);});
    upBtn.disabled=remoteState.busy||!remoteState.parent;
    const homeBtn=button('~',()=>void browseRemote('~'));
    homeBtn.title='返回用户主目录';
    homeBtn.disabled=remoteState.busy;
    const pathInput=document.createElement('input');
    pathInput.type='text';
    pathInput.className='cg-library-remote-path';
    pathInput.value=remoteState.path||'~';
    pathInput.placeholder='~ 或 /eda/project/lib';
    pathInput.setAttribute('aria-label','远端目录路径');
    pathInput.disabled=remoteState.busy;
    pathInput.oninput=()=>{remoteState.path=pathInput.value;};
    pathInput.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229)return;if(e.key==='Enter'){e.preventDefault();void browseRemote(remoteState.path||'~');}});
    const goBtn=button(remoteState.busy?'读取中…':'前往',()=>void browseRemote(remoteState.path||'~'));
    goBtn.disabled=remoteState.busy;
    const filterInput=document.createElement('input');
    filterInput.type='search';
    filterInput.className='cg-library-remote-filter';
    filterInput.value=remoteState.filter;
    filterInput.placeholder='过滤库 / 单元 / 网表…';
    filterInput.setAttribute('aria-label','过滤远端条目');
    filterInput.oninput=()=>{
      const pos=filterInput.selectionStart;
      remoteState.filter=filterInput.value;
      renderRemotePane();
      const nextFilter=remotePane.querySelector('.cg-library-remote-filter');
      if(nextFilter){
        nextFilter.focus();
        if(Number.isInteger(pos))try{nextFilter.setSelectionRange(pos,pos);}catch{}
      }
    };
    pathBar.append(upBtn,homeBtn,pathInput,goBtn,filterInput);
    remotePane.append(pathBar);

    // 2. Detected cds.lib Virtuoso libraries strip
    const q=remoteState.filter.trim().toLowerCase();
    const visibleCds=remoteState.cdsLibraries.filter(lib=>!q||String(lib.name||'').toLowerCase().includes(q));
    if(remoteState.cdsLibraries.length){
      const cdsBar=el('div',undefined,'cg-library-remote-cds');
      cdsBar.append(el('span',`cds.lib 识别到 ${remoteState.cdsLibraries.length} 个 Virtuoso 库：`,'cg-library-remote-cds-title'));
      for(const lib of visibleCds.slice(0,24)){
        const b=button(lib.name,()=>void browseRemote(lib.path));
        b.title=lib.path;
        b.disabled=remoteState.busy;
        cdsBar.append(b);
      }
      remotePane.append(cdsBar);
    }

    if(remoteState.error){
      remotePane.append(el('p',remoteState.error,'cg-library-remote-error'));
    }

    const rStatus=el('p',undefined,'cg-library-status');
    rStatus.setAttribute('role','status');
    if(remoteState.busy){
      rStatus.textContent=remoteState.busyMessage||'正在访问远端服务器…';
    }else if(remoteState.cwd){
      const vctx=remoteState.virtuosoContext;
      rStatus.textContent=`当前目录：${remoteState.cwd} · ${remoteState.entries.length} 项${remoteState.truncated?'（已截断）':''}${vctx?` · Virtuoso ${vctx.lib_name||''}/${vctx.cell_name||''}`:''}`;
    }else{
      rStatus.textContent='选择上方服务器并点击「前往」，即可浏览远端 Virtuoso 库与网表。';
    }
    remotePane.append(rStatus);

    // 3. Split browser (Left: directories / Virtuoso cells / netlists, Right: inspector + open action)
    const split=el('div',undefined,'cg-library-remote-split');
    const listBox=el('div',undefined,'cg-library-remote-list');
    const visibleEntries=remoteState.entries.filter(item=>!q||String(item.name||'').toLowerCase().includes(q));
    if(!visibleEntries.length){
      listBox.append(el('div',remoteState.busy?'正在读取远端目录…':(remoteState.cwd?'当前目录下没有匹配的文件夹、Virtuoso 单元或网表。':'请先选择服务器浏览远端目录。'),'cg-library-remote-empty'));
    }else{
      for(const item of visibleEntries){
        const row=document.createElement('button');
        row.type='button';
        row.className='cg-library-remote-item'+(remoteState.selectedEntryPath===item.path?' is-selected':'');
        const icon=item.virtuoso_kind==='cell'||item.virtuoso_kind==='schematic_view'
          ?'⚡ '
          :item.kind==='dir'
            ?'📁 '
            :'📄 ';
        row.append(el('span',icon+item.name,'cg-library-remote-item-name'));
        const tags=el('span',undefined,'cg-library-remote-tags');
        if(item.virtuoso_kind==='cell'){
          tags.append(el('span','原理图','cg-library-remote-tag'));
          if(Array.isArray(item.maestro_views)&&item.maestro_views.length){
            tags.append(el('span',`Maestro (${item.maestro_views.length})`,'cg-library-remote-tag is-maestro'));
          }
        }else if(item.virtuoso_kind==='schematic_view'){
          tags.append(el('span','schematic 视图','cg-library-remote-tag'));
        }else if(item.virtuoso_kind==='maestro_view'){
          tags.append(el('span','maestro','cg-library-remote-tag is-maestro'));
        }else if(item.kind==='file'&&Number.isFinite(item.size)){
          tags.append(el('span',formatBytes(item.size),'cg-library-remote-tag is-file'));
        }
        row.append(tags);
        row.onclick=()=>{
          remoteState.selectedEntryPath=item.path;
          renderRemotePane();
        };
        row.ondblclick=()=>{
          if(item.virtuoso_kind==='schematic_view'){
            void openRemoteSchematic(item.schematic_path||item.path);
          }else if(item.kind==='dir'){
            void browseRemote(item.path);
          }else if(item.kind==='file'){
            void openRemoteNetlist(item.path);
          }
        };
        listBox.append(row);
      }
    }

    const inspector=el('div',undefined,'cg-library-remote-inspector');
    const selectedItem=remoteState.entries.find(e=>e.path===remoteState.selectedEntryPath)||null;
    const vctx=remoteState.virtuosoContext;

    if(selectedItem?.virtuoso_kind==='cell'||selectedItem?.virtuoso_kind==='schematic_view'){
      const schPath=selectedItem.schematic_path||selectedItem.path;
      inspector.append(
        el('h3',selectedItem.name),
        el('p',`Virtuoso ${selectedItem.virtuoso_kind==='cell'?'单元（含 schematic 视图）':'schematic 视图'} · ${schPath}`,'cg-library-remote-meta'),
      );
      if(Array.isArray(selectedItem.maestro_views)&&selectedItem.maestro_views.length){
        inspector.append(el('p',`检测到 Maestro 仿真视图：${selectedItem.maestro_views.join(', ')}`,'cg-library-remote-meta'));
      }
      const opts=el('div',undefined,'cg-library-remote-opts');
      const rnlLab=document.createElement('label'),rnlChk=document.createElement('input');
      rnlChk.type='checkbox';rnlChk.checked=remoteState.preserveRnl;rnlChk.disabled=remoteState.busy;
      rnlChk.onchange=()=>{remoteState.preserveRnl=rnlChk.checked;};
      rnlLab.append(rnlChk,document.createTextNode('保留 Virtuoso 原图坐标与连线 (RNL)'));
      const maeLab=document.createElement('label'),maeChk=document.createElement('input');
      maeChk.type='checkbox';maeChk.checked=remoteState.includeMaestro;maeChk.disabled=remoteState.busy;
      maeChk.onchange=()=>{remoteState.includeMaestro=maeChk.checked;};
      maeLab.append(maeChk,document.createTextNode('同步解析 Maestro 仿真配置'));
      const subSel=document.createElement('select');
      subSel.disabled=remoteState.busy;
      subSel.title='自动：纯电路单元自动封装为 subckt，测试台保留顶层网表';
      subSel.append(
        new Option('导出形态：自动（单元→subckt / TB→顶层）','auto'),
        new Option('导出形态：封装为可复用子电路 (subckt)','subckt'),
        new Option('导出形态：平铺顶层网表 (Top-level)','top'),
      );
      subSel.value=remoteState.exportSubcktMode||'auto';
      subSel.onchange=()=>{remoteState.exportSubcktMode=subSel.value;};
      opts.append(rnlLab,maeLab,subSel);
      inspector.append(opts);
      const acts=el('div',undefined,'cg-library-remote-actions');
      const openBtn=button(remoteState.busy?'正在导出…':'打开远端原理图到画布',()=>void openRemoteSchematic(schPath));
      openBtn.className='is-primary';openBtn.disabled=remoteState.busy;
      const enterBtn=button('进入目录查看视图',()=>void browseRemote(selectedItem.path));
      enterBtn.disabled=remoteState.busy;
      acts.append(openBtn);
      if(selectedItem.kind==='dir')acts.append(enterBtn);
      inspector.append(acts);
    }else if(selectedItem?.kind==='file'){
      inspector.append(
        el('h3',selectedItem.name),
        el('p',`远端网表文件${Number.isFinite(selectedItem.size)?`（${formatBytes(selectedItem.size)}）`:''} · ${selectedItem.path}`,'cg-library-remote-meta'),
        el('p','导入时自动附带同目录下的相对 include 依赖文件；若为纯 Spectre/SPICE 网表，AInalog 将自动用 RNL Solver 布局并绘制原理图。','cg-library-remote-meta'),
      );
      const acts=el('div',undefined,'cg-library-remote-actions');
      const openBtn=button(remoteState.busy?'正在导入…':'导入选中网表到画布',()=>void openRemoteNetlist(selectedItem.path));
      openBtn.className='is-primary';openBtn.disabled=remoteState.busy;
      acts.append(openBtn);
      inspector.append(acts);
    }else if(selectedItem?.kind==='dir'){
      inspector.append(
        el('h3',selectedItem.name),
        el('p',`远端文件夹 · ${selectedItem.path}`,'cg-library-remote-meta'),
        el('p','双击或点击下方按钮进入该目录浏览子目录、cds.lib 与电路单元。','cg-library-remote-meta'),
      );
      const acts=el('div',undefined,'cg-library-remote-actions');
      const enterBtn=button('进入目录',()=>void browseRemote(selectedItem.path));
      enterBtn.className='is-primary';enterBtn.disabled=remoteState.busy;
      acts.append(enterBtn);
      inspector.append(acts);
    }else if(vctx){
      inspector.append(
        el('h3',`${vctx.lib_name||'Virtuoso'} / ${vctx.cell_name||''}`),
        el('p',`已进入 Virtuoso 单元目录（视图：${(vctx.views||[]).join(', ')||'schematic'}）`,'cg-library-remote-meta'),
      );
      const opts=el('div',undefined,'cg-library-remote-opts');
      const rnlLab=document.createElement('label'),rnlChk=document.createElement('input');
      rnlChk.type='checkbox';rnlChk.checked=remoteState.preserveRnl;rnlChk.disabled=remoteState.busy;
      rnlChk.onchange=()=>{remoteState.preserveRnl=rnlChk.checked;};
      rnlLab.append(rnlChk,document.createTextNode('保留 Virtuoso 原图坐标与连线 (RNL)'));
      const maeLab=document.createElement('label'),maeChk=document.createElement('input');
      maeChk.type='checkbox';maeChk.checked=remoteState.includeMaestro;maeChk.disabled=remoteState.busy;
      maeChk.onchange=()=>{remoteState.includeMaestro=maeChk.checked;};
      maeLab.append(maeChk,document.createTextNode('同步解析 Maestro 仿真配置'));
      const subSel=document.createElement('select');
      subSel.disabled=remoteState.busy;
      subSel.title='自动：纯电路单元自动封装为 subckt，测试台保留顶层网表';
      subSel.append(
        new Option('导出形态：自动（单元→subckt / TB→顶层）','auto'),
        new Option('导出形态：封装为可复用子电路 (subckt)','subckt'),
        new Option('导出形态：平铺顶层网表 (Top-level)','top'),
      );
      subSel.value=remoteState.exportSubcktMode||'auto';
      subSel.onchange=()=>{remoteState.exportSubcktMode=subSel.value;};
      opts.append(rnlLab,maeLab,subSel);
      const mviews=vctx.maestro_views||[];
      if(mviews.length){
        const mSel=document.createElement('select');
        mSel.disabled=remoteState.busy||!remoteState.includeMaestro;
        for(const mv of mviews)mSel.append(new Option(`Maestro: ${mv.name}`,mv.name));
        mSel.value=remoteState.maestroView||mviews[0].name;
        mSel.onchange=()=>{remoteState.maestroView=mSel.value;};
        opts.append(mSel);
      }
      inspector.append(opts);
      const acts=el('div',undefined,'cg-library-remote-actions');
      const openBtn=button(remoteState.busy?'正在导出…':'打开当前 Virtuoso 原理图到画布',()=>void openRemoteSchematic(vctx.schematic_dir));
      openBtn.className='is-primary';openBtn.disabled=remoteState.busy;
      acts.append(openBtn);
      inspector.append(acts);
    }else{
      inspector.append(
        el('h3','远端 Virtuoso / SSH 电路库'),
        el('p','1. 选择上方已连接的 EDA 服务器并浏览目录（若目录含 cds.lib，顶部会自动列出全部 Virtuoso 库，点击直达）；','cg-library-remote-meta'),
        el('p','2. 单击左侧任意 Virtuoso 单元（⚡ 标记）或网表文件（📄 标记）即可在此查看视图与选项，一键导出并渲染到 AInalog 画布。','cg-library-remote-meta'),
      );
    }

    split.append(listBox,inspector);
    remotePane.append(split);
  }

  function render(){
    syncScopeTabs();
    const archivedMeta=countArchivedLocalItems(data);
    archiveLabel.hidden=archivedMeta.total===0;
    if(archivedMeta.total>0)archiveLabel.lastChild.textContent=`显示历史归档 (${archivedMeta.total})`;
    const baseLibs=prepareLocalLibraries(data,{
      includeArchived:archiveToggle.checked||Boolean(search.value.trim()),
      includeBuiltinReference:typeof onReference==='function',
    });
    const filtered=filterLibraries(baseLibs,search.value);options(libraries,filtered,selected.library,formatLibraryName);const library=filtered.find(x=>x.id===libraries.value);
    const hierarchy=populateCells(library,selected.cell);const cell=library?.cells.find(x=>x.id===cells.value);const cellViews=displayViewsForCell(cell,{library,libraries:baseLibs});options(views,cellViews,selected.view,formatViewLabel);
    selected={library:libraries.value,cell:cells.value,view:views.value};const exact=selection();
    renderCrud(exact);
    const canonicalView=exact.view?.backingViewId?exact.cell?.views.find(v=>v.id===exact.view.backingViewId)||exact.view:exact.view;
    const nextKey=JSON.stringify([exact.library?.id,exact.cell?.id,canonicalView?.id]);if(nextKey!==selectionKey){selectionKey=nextKey;onSelection(canonicalView?{library:exact.library,cell:exact.cell,view:canonicalView}:null);}
    crumb.textContent=exact.cell?[formatLibraryName(exact.library),exact.cell.name,exact.view?formatViewLabel(exact.view):''].filter(Boolean).join(' / '):loaded?'没有匹配的单元':'按项目、顶层与视图浏览';
    const summaryText=exact.view?.virtualSymbol
      ?'该单元的符号（@DEFINE-SYMBOL）内嵌于 RNL 原理图源码中；打开后可查看 SVG 符号与定义代码。'
      :exact.view?.id==='veriloga'
        ?(exact.view.files?.length>1
          ?`包含本单元引用的 ${exact.view.files.length} 个 Verilog-A (.va) 行为模型。`
          :`Verilog-A 行为模型源码（${exact.view.entry.split('/').pop()}）。`)
        :(exact.cell?.description||exact.library?.description||'');
    summary.textContent=summaryText;
    summary.hidden=!summaryText;
    const topCell=hierarchy?.primary||null,topRnl=topCell?.views?.find(v=>v.kind==='rnl')||null;
    openTop.hidden=!topRnl||exact.cell?.id===topCell?.id&&exact.view?.id===topRnl?.id;
    openTop.disabled=busy||loading||crudBusy||!topRnl;
    openTop.textContent=topCell?`打开项目顶层 (${topCell.name})`:'打开项目顶层';
    open.textContent=busy?'正在打开…':exact.view?.id==='veriloga'?'打开 Verilog-A 代码':exact.view?.id==='symbol'?'打开符号视图':exact.view?.kind==='rnl'?'打开原理图':'查看文件';open.disabled=busy||loading||crudBusy||!exact.view;
    refresh.disabled=reference.disabled=search.disabled=archiveToggle.disabled=busy||loading||crudBusy;close.disabled=busy||crudBusy;
    const hiddenArchiveNote=archivedMeta.total>0&&!archiveToggle.checked&&!search.value.trim()?`（已隐藏 ${archivedMeta.total} 项历史归档）`:'';
    status.title=usingLiveCatalog?(liveCapabilities?.workspace_dir||''):'';
    if(!busy&&!loading&&loaded){
      const writableCount=writableLibraries().length;
      if(usingLiveCatalog&&!data.length&&!search.value.trim()&&!errors.length){
        status.textContent='当前本机电路库工作区为空，可点击「+ 新建电路库」创建，或点击「打开 5T-OTA」查看内置示例。';
      }else{
        const liveTag=usingLiveCatalog?` · 本机实时目录（${writableCount} 个可写库）`:'';
        status.textContent=`${filtered.length} 个本地项目 · ${filtered.reduce((n,l)=>n+l.cells.length,0)} 个单元${hiddenArchiveNote}${liveTag}`+(errors.length?` · ${errors.length} 个库读取失败：${errors.map(x=>x.name+'：'+x.message).join('；')}`:'');
      }
    }
    if(activeScope==='remote')renderRemotePane();
  }
  async function load({force=false}={}){
    if(busy||disposed||(loading&&!force))return;hidePreview();request?.abort();request=new AbortController();loading=true;status.textContent=bridgeConnected()?'读取本机电路库目录…':'读取已发布的库目录…';render();
    try{
      if(bridgeConnected()){
        const pubPromise=publishedFallback?Promise.resolve({libraries:publishedFallback,errors:[]}):client.load({signal:request.signal}).catch(()=>({libraries:[],errors:[]}));
        const [cap,liveCat,pubResult]=await Promise.all([bridge.request('capability',{}),bridge.request('catalog',{}),pubPromise]);
        if(disposed||request.signal.aborted)return;
        if(pubResult?.libraries?.length)publishedFallback=pubResult.libraries;
        const normalized=normalizeLiveCatalog(liveCat,publishedFallback||[]);
        data=mergeLiveAndPublishedLibraries(normalized.libraries,publishedFallback||[]);
        errors=[];loaded=true;usingLiveCatalog=true;liveBaseCommit=normalized.baseCommit;liveCapabilities=cap;
      }else{
        const result=await client.load({signal:request.signal});
        if(disposed||request.signal.aborted)return;
        data=result.libraries.map(lib=>({...lib,origin:'published'}));errors=result.errors;loaded=true;usingLiveCatalog=false;liveBaseCommit=null;liveCapabilities=null;publishedFallback=result.libraries;
      }
    }
    catch(error){if(!disposed&&!request.signal.aborted){data=[];loaded=false;usingLiveCatalog=false;liveBaseCommit=null;liveCapabilities=null;status.textContent='库目录暂不可用：'+error.message+' 5T-OTA 示例仍可使用。';}}
    finally{loading=false;if(!disposed)render();}
  }
  async function ensureLoaded(){
    if(!loaded)await load();
    return data;
  }
  function hidePreview(){previewRequest?.abort();previewRequest=null;previewValue=null;preview.hidden=true;}
  async function loadPreview(value,path){
    if(disposed||value!==previewValue||value.view.kind==='rnl'||!value.view.files.includes(path))return;
    if(value.cell?.builtinReference&&typeof getReferenceSource==='function'){
      previewTitle.textContent=path;
      previewText.textContent=String(getReferenceSource()||'');
      preview.hidden=false;
      status.textContent='已读取内置示例 '+path;
      return;
    }
    previewRequest?.abort();const current=new AbortController();previewRequest=current;previewTitle.textContent=path;previewText.textContent='正在读取…';status.textContent='读取 '+path+'…';
    try{const bundle=await loadViewForValue(value,{...value.view,entry:path},{signal:current.signal});if(disposed||current.signal.aborted||previewRequest!==current||previewValue!==value)return;previewText.textContent=bundle.text;preview.hidden=false;status.textContent='已读取 '+path;}
    catch(error){if(disposed||current.signal.aborted||previewRequest!==current||previewValue!==value)return;previewText.textContent='打开失败：'+error.message;preview.hidden=false;status.textContent=previewText.textContent;notify(previewText.textContent,{kind:'error'});}
    finally{if(previewRequest===current)previewRequest=null;}
  }
  previewFile.onchange=()=>{if(previewValue)void loadPreview(previewValue,previewFile.value);};
  async function openValue(value,{closeDialog=true}={}){
    if(busy||loading||crudBusy||!value?.view)return false;hidePreview();
    if(value.cell?.builtinReference){
      if(value.view.kind!=='rnl'){
        previewValue=value;
        previewFile.replaceChildren(...value.view.files.map(path=>new Option(path,path)));
        previewFile.value=value.view.entry;
        void loadPreview(value,value.view.entry);
        return false;
      }
      if(typeof onReference==='function'){
        busy=true;render();
        if(closeDialog&&dialog.open)dialog.close();
        try{
          const opened=await onReference({viewId:value.view.id});
          if(opened!==false&&value.view.virtualSymbol){
            notify('已打开 5T-OTA · 五管跨导运放 的符号视图（左侧「符号」面板可查看内嵌符号）。');
          }
          return opened!==false;
        }catch(error){notify(error?.message||String(error),{kind:'error'});return false;}
        finally{busy=false;if(!disposed)render();}
      }
      return false;
    }
    const isLiveOrigin=value.library?.origin==='working'||(usingLiveCatalog&&value.library?.origin!=='published');
    const openMeta={origin:isLiveOrigin?'working':'published',base_commit:isLiveOrigin?liveBaseCommit:null};
    if((value.view.id==='veriloga'||value.view.kind==='veriloga')&&typeof onOpenVerilogA==='function'){
      request?.abort();request=new AbortController();busy=true;status.textContent=`读取 Verilog-A 模型 ${value.view.entry.split('/').pop()}…`;render();
      let errorText='',result=false;
      try{
        const entryBundle=await loadViewForValue(value,{...value.view,entry:value.view.entry},{signal:request.signal});
        if(disposed||request.signal.aborted)return false;
        const siblings=value.view.files.map(path=>({
          path,
          moduleName:verilogaModuleBasename(path),
          libraryId:value.view.sourceLibraryId||value.library.id,
          libraryName:value.library.name,
          text:path===value.view.entry?entryBundle.text:null,
        }));
        if(closeDialog&&dialog.open)dialog.close();
        const opened=await onOpenVerilogA({...value,...openMeta,path:value.view.entry,text:entryBundle.text,siblings,client});
        if(opened!==false){result=true;notify(`已打开 Verilog-A 模型 ${verilogaModuleBasename(value.view.entry)}。`);}
      }catch(error){if(!disposed){errorText='打开 Verilog-A 失败：'+error.message;notify(errorText,{kind:'error'});}}
      finally{busy=false;if(!disposed){render();if(errorText&&closeDialog){status.textContent=errorText;if(!dialog.open)dialog.showModal();}}}
      return result;
    }
    if(value.view.kind!=='rnl'){previewValue=value;previewFile.replaceChildren(...value.view.files.map(path=>new Option(path,path)));previewFile.value=value.view.entry;void loadPreview(value,value.view.entry);return false;}
    request?.abort();request=new AbortController();busy=true;status.textContent=`读取 ${value.view.files.length} 个已列出的文件…`;render();
    let errorText='',result=false;
    try{const bundle=await loadViewForValue(value,value.view,{signal:request.signal});if(disposed||request.signal.aborted)return false;
      if(closeDialog&&dialog.open)dialog.close();
      const opened=await onOpen({...value,...openMeta,bundle});
      if(opened!==false){result=true;notify(value.view.virtualSymbol?('已打开 '+value.cell.name+' 的符号视图（左侧「符号」面板可查看 SVG、引脚坐标与定义源码）。'):('已打开项目 '+formatLibraryName(value.library)+' · '+value.cell.name+'；可在原理图内双击下钻子模块。'));}
    }catch(error){if(!disposed){errorText='打开失败：'+error.message;notify(errorText,{kind:'error'});}}
    finally{busy=false;if(!disposed){render();if(errorText&&closeDialog){status.textContent=errorText;if(!dialog.open)dialog.showModal();}}}
    return result;
  }
  async function openSelected(){return openValue(selection(),{closeDialog:true});}
  async function openProjectTop(libraryId=null,cellId=null){
    await ensureLoaded();
    const displayLibs=prepareLocalLibraries(data,{includeArchived:true,includeBuiltinReference:typeof onReference==='function'});
    const library=libraryId?displayLibs.find(x=>x.id===libraryId):displayLibs.find(x=>x.id===libraries.value);
    if(!library)return false;
    const h=classifyLibraryHierarchy(library);
    const cell=(cellId?library.cells.find(c=>c.id===cellId):null)||h.primary;
    const view=cell?.views?.find(v=>v.kind==='rnl')||h.primary?.views?.find(v=>v.kind==='rnl');
    if(!cell||!view)return false;
    selected={library:library.id,cell:cell.id,view:view.id};
    render();
    return openValue({library,cell,view},{closeDialog:dialog.open});
  }
  async function openReference(opts={}){if(busy||loading||crudBusy||typeof onReference!=='function')return;hidePreview();busy=true;render();if(dialog.open)dialog.close();try{await onReference(opts);}catch(error){notify(error.message,{kind:'error'});}finally{busy=false;render();}}
  function show(opts={}){
    if(disposed)return;
    const requestedTab=opts?.tab==='remote'&&remoteLibrary?'remote':(opts?.tab==='local'?'local':activeScope);
    if(!dialog.open)dialog.showModal();
    setActiveScope(requestedTab);
    if(activeScope==='local'){
      search.focus();
      if(!loaded||(bridgeConnected()&&!usingLiveCatalog))void load();
    }
  }
  const offBridge=bridge?.subscribe?.(()=>{if(disposed)return;loaded=false;if(dialog.open)void load({force:true});else render();});
  const offRemote=remoteLibrary?.subscribe?.(()=>{
    if(disposed)return;
    if(!remoteConnected()){
      remoteState.hostsLoaded=false;
      remoteState.cwd='';
      remoteState.entries=[];
      remoteState.cdsLibraries=[];
      remoteState.virtuosoContext=null;
    }else if(dialog.open&&activeScope==='remote'&&!remoteState.hostsLoaded&&!remoteState.hostsLoading){
      void loadRemoteHosts({autoBrowse:true});
    }
    syncScopeTabs();
    if(dialog.open){
      if(activeScope==='remote')renderRemotePane();
      else render();
    }
  });
  const offMutation=bridge?.subscribeMutation?.(event=>{
    if(disposed||crudBusy)return;
    if(['create_library','create_cell','clone_cell','create_view','create_branch','switch_branch','restore','commit','register_cell','rename_cell','delete_cell','delete_library','delete_view'].includes(event?.operation)){
      loaded=false;if(dialog.open)void load({force:true});
    }
  });
  search.oninput=()=>{hidePreview();render();};
  archiveToggle.onchange=()=>{selected={library:null,cell:null,view:null};hidePreview();render();};
  libraries.onchange=()=>{selected={library:libraries.value,cell:null,view:null};hidePreview();render();};
  cells.onchange=()=>{selected.cell=cells.value;selected.view=null;hidePreview();render();};views.onchange=()=>{selected.view=views.value;hidePreview();render();};
  views.ondblclick=()=>void openSelected();views.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void openSelected();}};
  dialog.addEventListener('keydown',event=>event.stopPropagation());dialog.addEventListener('cancel',event=>{if(busy||crudBusy||remoteState.busy)event.preventDefault();});
  render();
  function resolveLiveCellForPath(path,{libraryId=null,cellId=null}={}){
    const target=String(path||'').replace(/^\/+/,'');
    if(!target)return null;
    if(libraryId&&cellId){
      const matchedLib=data.find(l=>l.id===libraryId);
      if(matchedLib&&matchedLib.origin==='published')return null;
      return {library_id:libraryId,cell_id:cellId};
    }
    for(const lib of writableLibraries()){
      if(libraryId&&lib.id!==libraryId)continue;
      for(const cell of lib.cells||[]){
        const dir=(cell.directory||'').replace(/\/+$/,'')+'/';
        const inView=(cell.views||[]).some(v=>v.entry===target||(v.files||[]).includes(target));
        if(inView||(dir.length>1&&target.startsWith(dir)))return {library_id:lib.id,cell_id:cell.id};
      }
    }
    return null;
  }
  async function readFile(path,{libraryId=null,cellId=null,signal}={}){
    const target=String(path||'').replace(/^\/+/,'');
    if(usingLiveCatalog&&bridgeConnected()){
      const scope=resolveLiveCellForPath(target,{libraryId,cellId});
      if(scope){
        const file=await bridge.request('read_file',{...scope,path:target});
        if(file.path===target&&typeof(file.text??file.content)==='string')return file.text??file.content;
      }
    }
    const bundle=await client.loadView({id:'veriloga',kind:'veriloga',label:'Verilog-A',entry:target,files:[target]},{signal});
    return bundle.text;
  }
  return {show,openLocal:()=>show({tab:'local'}),openRemote:()=>show({tab:'remote'}),openProjectTop,ensureLoaded,readFile,loadCell:(library,cell,view)=>loadViewForValue({library,cell,view},view),getLibraries:()=>data,getClient:()=>client,destroy(){disposed=true;offBridge?.();offRemote?.();offMutation?.();request?.abort();hidePreview();dialog.remove();launcher.remove();entry.remove();css.remove();}};
}
