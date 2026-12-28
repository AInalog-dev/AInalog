// A managed workspace never falls back to the browser snapshot store.
export function workingVersions(root,bridge,notify){
  let revision='',generation=0,dirty=false;
  const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const json=x=>JSON.stringify(x,null,2);
  async function show(ref,force=false){
    const key=JSON.stringify(ref);
    if(!ref){revision='';generation++;return;}
    if(!force&&key===revision)return;
    if(dirty&&!confirm('当前源码尚未应用，丢弃输入并刷新？'))return;
    revision=key;dirty=false;
    const ticket=++generation;
    const read=(op,args={})=>bridge.request(op,args);
    const ui=el('div'),output=el('pre'),panel=el('section');
    output.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere';
    ui.style.cssText='overflow:auto;padding:12px;line-height:1.7;overflow-wrap:anywhere';
    const print=x=>{output.textContent=typeof x==='string'?x:json(x);};
    const button=(label,fn)=>{
      const b=el('button',label);b.type='button';
      b.onclick=async()=>{
        b.disabled=true;
        try{await fn();}
        catch(err){print(err.message+'\n'+json(err.data||{}));notify(err.message,{kind:'error'});}
        finally{b.disabled=false;}
      };return b;
    };
    ui.append(button('刷新',()=>show(ref,true)),panel,output);
    root.replaceChildren(ui);
    try{
      const state=await read('workspace_status');
      if(ticket!==generation)return;
      const {workspace_id,workspace_revision,base_commit,branch}=state;
      if(ref.workspace_id!==workspace_id)throw Error('工作区已变化，请重新打开电路。');
      const base={workspace_id,workspace_revision,base_commit,branch};
      const exec=async(operation,args)=>{
        if(dirty)throw Error('请先应用源码编辑。');
        const r=await bridge.request('execute',{operation,args:{...base,...args},idempotency_key:crypto.randomUUID()});
        notify('工作树操作已完成 '+(r.commit||r.checkpoint||r.status||''));
        if(ticket===generation){await show(ref,true);if(r.url||r.checkpoint||r.ci_run)notify(r.url||json(r.ci_run||r.checkpoint));}
        return r;
      };
      panel.append(el('h3','工作树 · '+branch+'  '+base_commit.slice(0,10)));
      const chosen=new Map(),versions={};
      const selected=()=>[...chosen].filter(([,n])=>n.checked).map(([p])=>p);
      function file(path,label,stage=false){
        const row=el('div'),box=el('input'),name=el('label');
        box.type='checkbox';chosen.set(path,box);
        name.append(box,document.createTextNode(label+' '+path));row.append(name);
        if(stage){
          const sel=el('select');
          for(const [k,v] of [['','暂存有改动'],['working','使用工作树'],['index','使用暂存']])sel.add(new Option(v,k));
          sel.onchange=()=>versions[path]=sel.value;row.append(sel);
        }
        panel.append(row);
      }
      for(const x of state.changes)file(x.path,x.status,x.staged);
      if(!state.changes.length)panel.append(el('p','没有待提交的电路文件'));
      panel.append(el('p','受影响的设计 · '+state.dependents.map(r=>r.cell_id).join('、')),
        el('p','待重新验证 · '+state.testbenches.filter(r=>r.status==='pending').map(r=>r.cell_id).join('、')));
      for(const issue of state.issues)panel.append(el('p',issue));
      panel.append(button('差异',async()=>print((await read('diff',{...base,paths:selected()})).files.map(f=>f.category+'\n'+f.diff).join('\n'))),
        button('提交所选文件',async()=>{
          const args={...base,paths:selected(),versions};
          let preview;
          try{preview=await read('commit_preview',args);}
          catch(err){
            const related=err.data?.error?.details?.related_paths||err.data?.details?.related_paths||err.data?.related_paths;
            if(related?.length&&confirm(err.message+'\n同时选中以下候选文件再检查？\n'+related.join('\n')))
              for(const p of related)if(chosen.has(p))chosen.get(p).checked=true;
            throw err;
          }
          const message=prompt('提交到 '+branch+'\n'+preview.paths.join('\n')+'\n提交说明');
          if(message)await exec('commit',{...args,message,preview_id:preview.preview_id});
        }),button('新分支',async()=>{
          const name=prompt('新分支名称，保留草稿');if(name)await exec('create_branch',{name});
        }),button('切换分支',async()=>{
          const name=prompt('选择分支\n'+state.branches.join('\n'));
          if(!name)return;
          const stash=!!state.changes.length&&confirm('切换前将当前仓库全部改动存入 stash，含未跟踪文件？取消将停止切换。');
          if(!state.changes.length||stash)await exec('switch_branch',{name,stash});
        }));
      const history=async()=>{const h=await read('history');return h.history.map(x=>x.commit+' '+x.title).join('\n');};
      panel.append(el('h4','历史与评审'),button('提交历史',async()=>print(await history())),
        button('恢复到工作树',async()=>{
          const target=prompt('完整历史提交哈希');if(!target)return;
          const scope=prompt('cell 恢复当前单元，design 同时恢复依赖','cell');if(!scope)return;
          const args={...ref,...base,target,scope};
          const preview=await read('restore_preview',args);
          if(confirm('恢复以下文件并检查共享依赖？\n'+json(preview)))await exec('restore',{...args,preview_id:preview.preview_id});
        }),button('发起评审',async()=>{
          const base_commit_for_review=prompt('评审基线完整哈希，目标为 '+base_commit);if(!base_commit_for_review)return;
          const title=prompt('评审标题');if(!title)return;
          const base_branch=prompt('仅本地评审请留空，发布 GitHub PR 请填目标分支','');
          if(base_branch===null||base_branch&&!confirm('确认推送 '+branch+' 并创建 GitHub PR 到 '+base_branch+'？'))return;
          const result=await exec('submit_pr',{title,base_commit_for_review,base_branch,publish:!!base_branch});
          notify(result.url||'本地评审已记录');
        }),button('关联 TB 运行',async()=>{
          const run_id=prompt('待核验的 run_id');if(run_id)await exec('run_tb_ci',{...ref,run_id});
        }));
      panel.append(button('改名',async()=>{
        const new_cell_id=prompt('重命名 '+ref.cell_id+' 并更新引用');
        if(new_cell_id)await exec('rename_cell',{...ref,...base,new_cell_id});
      }),button('删除预览',async()=>{
        const scope=prompt('范围 · cell / view / library','cell');
        if(!scope)return;
        const args={...ref,...base,scope};
        const preview=await read('delete_preview',args);print(preview);
        if(!preview.total_dependents&&confirm('删除以下文件并保留本地恢复点？\n'+preview.files_to_delete.join('\n')+'\n未提交的内容\n'+preview.dirty_paths.join('\n')))
          await exec('delete_'+scope,args);
      }),button('恢复检查点',async()=>{
        const checkpoint=prompt('输入写盘回执中的 checkpoint');if(checkpoint)await exec('restore_checkpoint',{checkpoint});
      }));
      panel.append(button('运行当前测试台',async()=>{
        const host_id=prompt('指定运行主机，本次将使用远端仿真资源');
        if(host_id&&confirm('提交 '+ref.cell_id+' 到 '+host_id+'？'))
          await exec('run_tb_ci',{...ref,host_id,run_key:'ci-'+crypto.randomUUID(),submit_sim:true});
      }));
      if(state.ci_runs?.length)panel.append(button('验证记录',()=>print(state.ci_runs)));
      if(state.reviews?.length)panel.append(button('本地评审记录',()=>print(state.reviews)));
      const editor=el('textarea'),slot=el('div');
      editor.style.cssText='width:100%;min-height:250px;font:13px monospace';
      editor.oninput=()=>{dirty=true;editor.dataset.unsavedSource='1';};
      panel.append(el('h4','工作树源码'),button('打开文件',async()=>{
        if(dirty)throw Error('请先应用或放弃编辑');
        const path=prompt('规范路径',selected()[0]||'lib/'+ref.library_id+'/'+ref.cell_id+'/'+ref.view_id+'/'+ref.cell_id+'.scs');
        if(!path)return;
        const [,library_id,cell_id]=path.split('/');
        const file=await read('read_file',{...base,path,library_id,cell_id});
        dirty=false;delete editor.dataset.unsavedSource;
        editor.value=file.text;
        async function apply(){
          const changes={[path]:editor.value},hashes={[path]:file.sha256};
          dirty=false;delete editor.dataset.unsavedSource;
          try{
            const r=await exec('apply_changes',{changes,hashes,allow_invalid:true});
            if(!r.valid)notify('已保存无效草稿，修复后才能提交或仿真。'+r.issues.join('\n'),{kind:'error'});
          }catch(e){dirty=true;editor.dataset.unsavedSource='1';throw e;}
        }
        const save=button('应用到工作树',apply);
        editor.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();save.click();}};
        slot.replaceChildren(el('p',path),editor,save,button('放弃输入',()=>{dirty=false;delete editor.dataset.unsavedSource;slot.replaceChildren();}));
      }),slot);
      for(const directory of state.pending_registration||[]){
        panel.append(button('待登记 · '+directory,async()=>{
          const preview=await read('preview_unregistered',{directory});
          print(preview);
          const cell=prompt('核对文件后输入完整 Cell 登记 JSON\n'+json(preview.files));if(!cell)return;
          const [,library_id,cell_id]=directory.split('/');
          await exec('register_cell',{library_id,cell_id,cell:JSON.parse(cell)});
        }));
      }
    }catch(e){print(e.message);}
  }
  return show;
}
