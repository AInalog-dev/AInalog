// Unified Pull Request submission dialog: automatically saves edits, commits to Git,
// and creates/updates the GitHub Pull Request with structured RNL red/green diff preview.
import {parseCircuitDiff,selectDiffSections,shortFileName} from '../../library/history-diff.js';
import {
  GITHUB_PAT_CREATE_URL,
  createGitHubPullRequestDirect,
  isOfficialAInalogRepo,
  parseGitHubRepo,
  readGitHubRepoConfig,
  readStoredGitHubPat,
  writeGitHubRepoConfig,
  writeStoredGitHubPat,
} from '../github-repo-config.js';

function createUnifiedDiff(path,beforeText,afterText){
  const a=String(beforeText??'').split(/\r?\n/);
  const b=String(afterText??'').split(/\r?\n/);
  if(a.length===b.length&&a.every((v,i)=>v===b[i]))return '';
  let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
  const ctx=2;
  const fromStart=Math.max(0,start-ctx);
  const aSlice=a.slice(fromStart,Math.min(a.length,a.length-end+ctx));
  const bSlice=b.slice(fromStart,Math.min(b.length,b.length-end+ctx));
  const headCtx=a.slice(fromStart,start).map(l=>' '+l);
  const removed=a.slice(start,a.length-end).map(l=>'-'+l);
  const added=b.slice(start,b.length-end).map(l=>'+'+l);
  const tailCtx=a.slice(a.length-end,Math.min(a.length,a.length-end+ctx)).map(l=>' '+l);
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${fromStart+1},${aSlice.length} +${fromStart+1},${bSlice.length} @@`,
    ...headCtx,
    ...removed,
    ...added,
    ...tailCtx,
  ].join('\n');
}

function downloadFile(fileName,text){
  const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  const a=document.createElement('a');
  a.href=url;a.download=fileName;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function openSavePrDialog({
  target,
  baselineText,
  currentText,
  editSummaries=[],
  bridge=null,
  onRequireConnector=null,
  onSaved=null,
  notify=()=>{},
}={}){
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const dialog=el('dialog',undefined,'cg-ed-dialog cg-ed-pr-dialog');
  dialog.setAttribute('aria-label','提交 Pull Request');

  const connected=()=>bridge?.getState?.()?.connected===true;
  const hasCellScope=Boolean(target?.library_id&&target?.cell_id&&target?.path);
  const dirty=currentText!==baselineText;
  const relPath=target?.path||target?.fileName||'circuit.scs';
  const fileBase=shortFileName(relPath);
  const rawDiff=createUnifiedDiff(relPath,baselineText,currentText);
  const parsedDiff=parseCircuitDiff(rawDiff,{fallbackPath:relPath});

  let busy=false,diffMode=parsedDiff.hasRnlChanges?'rnl':'circuit',statusText='',errorText='',prResult=null,savedCommit=null;
  const defaultTitle=editSummaries.length
    ? `更新 ${target?.cell_name||fileBase}：${editSummaries.slice(-2).join('、')}`.slice(0,96)
    : `更新 ${target?.cell_name||fileBase} 原理图与网表`;
  const defaultBody=[
    ...parsedDiff.summary.map(s=>`- ${s}`),
    ...(editSummaries.length?['','画布操作记录：',...editSummaries.slice(-8).map(s=>`- ${s}`)]:[]),
  ].join('\n');

  const savedRepoCfg=readGitHubRepoConfig();
  let titleVal=defaultTitle,bodyVal=defaultBody,branchVal='';
  let repoVal=savedRepoCfg.repo,baseBranchVal=savedRepoCfg.baseBranch||'main';
  let patVal=readStoredGitHubPat(),rememberPat=false;
  let submitMode=(connected()&&hasCellScope)?'bridge':'github-api';

  function render(){
    dialog.replaceChildren();
    const head=el('header',undefined,'cg-ed-dialog-head');
    head.append(el('strong','提交 Pull Request'));
    const closeBtn=el('button','×','cg-ed-close');closeBtn.type='button';closeBtn.disabled=busy;closeBtn.onclick=()=>dialog.close();
    head.append(closeBtn);
    dialog.append(head);

    const body=el('div',undefined,'cg-ed-dialog-body');
    const meta=el('div',undefined,'cg-ed-meta-bar');
    meta.append(
      el('span',hasCellScope?`${target.library_name||target.library_id} / ${target.cell_name||target.cell_id}`:fileBase,'cg-ed-meta-cell'),
      el('code',relPath,'cg-ed-meta-path'),
      el('span',currentText!==baselineText?'有待提交改动':'已同步','cg-ed-pill'+(currentText!==baselineText?' is-dirty':'')),
    );
    body.append(meta);

    if(errorText)body.append(el('p',errorText,'cg-ed-error'));
    if(statusText)body.append(el('p',statusText,'cg-ed-status'));
    if(prResult){
      const prBox=el('div',undefined,'cg-ed-pr-receipt');
      prBox.append(el('strong',`Pull Request ${prResult.action==='update'?'已更新':'已创建'}${prResult.number?' #'+prResult.number:''}`));
      if(prResult.branch)prBox.append(el('span',`分支：${prResult.branch}`,'cg-ed-meta-path'));
      if(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(prResult.url||'')){
        const a=el('a','前往 GitHub 查看 Pull Request ↗','cg-ed-link');
        a.href=prResult.url;a.target='_blank';a.rel='noopener';
        prBox.append(a);
      }
      body.append(prBox);
    }

    if(dirty){
      const diffWrap=el('section',undefined,'cg-ed-diff-box');
      if(parsedDiff.summary.length){
        const sum=el('div',undefined,'cg-ed-diff-summary');
        for(const line of parsedDiff.summary)sum.append(el('p',line));
        diffWrap.append(sum);
      }
      const modeBar=el('div',undefined,'cg-ed-diff-modes');
      for(const [id,label,disabled] of [
        ['rnl',`仅 RNL 变动 (${parsedDiff.rnlAdded+parsedDiff.rnlRemoved})`,!parsedDiff.hasRnlChanges],
        ['circuit',`网表与 RNL (${parsedDiff.circuitAdded+parsedDiff.circuitRemoved})`,!parsedDiff.hasCircuitChanges],
      ]){
        const btn=el('button',label,'cg-ed-mode-btn'+(diffMode===id?' is-active':''));
        btn.type='button';btn.disabled=disabled;
        btn.onclick=()=>{diffMode=id;render();};
        modeBar.append(btn);
      }
      diffWrap.append(modeBar);

      const sections=selectDiffSections(parsedDiff,diffMode);
      const code=el('div',undefined,'cg-ed-diff-lines');
      if(!sections.length){
        code.append(el('p','当前筛选下无可展示差异行。','cg-ed-muted'));
      }else{
        for(const sec of sections){
          for(const hunk of sec.hunks){
            code.append(el('div',hunk.header,'cg-ed-diff-hunk'));
            for(const row of hunk.lines.slice(0,120)){
              const r=el('div',undefined,'cg-ed-diff-line is-'+row.type);
              r.append(el('span',row.sign,'cg-ed-diff-sign'),el('span',row.text,'cg-ed-diff-text'));
              code.append(r);
            }
          }
        }
      }
      diffWrap.append(code);
      body.append(diffWrap);
    }else{
      body.append(el('p','当前画布尚无新增改动；如果本机已有未推提交，仍可直接提交 Pull Request。','cg-ed-muted'));
    }

    const canBridge=connected()&&hasCellScope;
    const modeSwitch=el('div',undefined,'cg-ed-diff-modes');
    for(const [id,label,disabled] of [
      ['bridge','本机 / 远端 Connector（复用 gh / SSH）',!canBridge],
      ['github-api','纯网页直连 GitHub API（免装软件）',false],
    ]){
      const btn=el('button',label,'cg-ed-mode-btn'+(submitMode===id?' is-active':''));
      btn.type='button';btn.disabled=disabled||busy;
      btn.onclick=()=>{submitMode=id;render();};
      modeSwitch.append(btn);
    }
    body.append(modeSwitch);

    const form=el('div',undefined,'cg-ed-form');
    const lRepo=el('label');lRepo.append(el('span','目标电路 GitHub 仓库（owner/repo 或完整链接）'));
    const inpRepo=document.createElement('input');inpRepo.value=repoVal;inpRepo.placeholder='例如 your-name/my-analog-circuits';inpRepo.disabled=busy;
    inpRepo.oninput=()=>{repoVal=inpRepo.value.trim();writeGitHubRepoConfig({repo:repoVal,baseBranch:baseBranchVal});};
    lRepo.append(inpRepo);
    if(isOfficialAInalogRepo(repoVal)){
      form.append(el('p','提醒：AInalog-dev/AInalog 是官方工具仓库，请填写你自己的电路 GitHub 仓库，避免误提 PR。','cg-ed-error'));
    }

    const lBase=el('label');lBase.append(el('span','目标基础分支'));
    const inpBase=document.createElement('input');inpBase.value=baseBranchVal;inpBase.placeholder='main';inpBase.disabled=busy;
    inpBase.oninput=()=>{baseBranchVal=inpBase.value.trim()||'main';writeGitHubRepoConfig({repo:repoVal,baseBranch:baseBranchVal});};
    lBase.append(inpBase);

    const l1=el('label');l1.append(el('span','PR / 提交标题'));
    const inpTitle=document.createElement('input');inpTitle.value=titleVal;inpTitle.maxLength=120;inpTitle.disabled=busy;
    inpTitle.oninput=()=>{titleVal=inpTitle.value;};
    l1.append(inpTitle);

    const l2=el('label');l2.append(el('span','改动说明'));
    const inpBody=document.createElement('textarea');inpBody.rows=3;inpBody.value=bodyVal;inpBody.disabled=busy;
    inpBody.oninput=()=>{bodyVal=inpBody.value;};
    l2.append(inpBody);

    const l3=el('label');l3.append(el('span','新建分支名（留空自动生成）'));
    const inpBranch=document.createElement('input');inpBranch.value=branchVal;inpBranch.placeholder=hasCellScope?`codex/library/${target.library_id}/${target.cell_id}`:'ainalog/circuit-update';inpBranch.disabled=busy;
    inpBranch.oninput=()=>{branchVal=inpBranch.value.trim();};
    l3.append(inpBranch);

    form.append(lRepo,lBase,l1,l2,l3);

    if(submitMode==='github-api'){
      const lPat=el('label');
      const patHead=el('span','GitHub Fine-grained Token（仅存本机浏览器，不经第三方服务器） ');
      const patLink=el('a','去生成单仓库 Token ↗','cg-ed-link');
      patLink.href=GITHUB_PAT_CREATE_URL;patLink.target='_blank';patLink.rel='noopener noreferrer';
      patHead.append(patLink);
      lPat.append(patHead);
      const inpPat=document.createElement('input');inpPat.type='password';inpPat.value=patVal;inpPat.placeholder='github_pat_...（仅需勾选单仓库 Contents 与 Pull requests 读写）';inpPat.disabled=busy;
      inpPat.oninput=()=>{patVal=inpPat.value.trim();writeStoredGitHubPat(patVal,{persist:rememberPat});};
      lPat.append(inpPat);
      const remWrap=el('label',undefined,'cg-ed-muted');
      const remChk=document.createElement('input');remChk.type='checkbox';remChk.checked=rememberPat;remChk.disabled=busy;
      remChk.onchange=()=>{rememberPat=remChk.checked;writeStoredGitHubPat(patVal,{persist:rememberPat});};
      remWrap.append(remChk,' 在此浏览器记住 Token');
      form.append(lPat,remWrap);
    }
    body.append(form);

    const actions=el('footer',undefined,'cg-ed-dialog-actions');
    const dlBtn=el('button','下载 .scs','cg-ed-btn');
    dlBtn.type='button';dlBtn.disabled=busy;
    dlBtn.onclick=()=>{downloadFile(fileBase,currentText);notify(`已下载 ${fileBase}`);};
    actions.append(dlBtn);

    if(!connected()&&typeof onRequireConnector==='function'){
      const connBtn=el('button','连接本机 / 远端','cg-ed-btn');
      connBtn.type='button';
      connBtn.onclick=()=>{dialog.close();onRequireConnector('提交 Pull Request');};
      actions.append(connBtn);
    }

    const prBtn=el('button',busy?'正在提交 PR…':(submitMode==='github-api'?'直连 GitHub 提交 PR':'提交 Pull Request'),'cg-ed-btn cg-ed-btn-primary');
    prBtn.type='button';prBtn.disabled=busy||!titleVal.trim()||isOfficialAInalogRepo(repoVal);
    prBtn.onclick=()=>void submitPullRequest();
    actions.append(prBtn);

    dialog.append(body,actions);
  }

  async function submitPullRequest(){
    if(busy)return;
    if(!titleVal.trim()){errorText='请填写 PR / 提交标题。';render();return;}
    if(isOfficialAInalogRepo(repoVal)){
      errorText='不能向官方工具仓库 AInalog-dev/AInalog 提交个人电路 PR，请填写你自己的 GitHub 仓库。';
      render();return;
    }
    writeGitHubRepoConfig({repo:repoVal,baseBranch:baseBranchVal});
    if(submitMode==='github-api'){
      busy=true;errorText='';statusText='正在通过 GitHub API 创建分支并提交 Pull Request…';render();
      try{
        writeStoredGitHubPat(patVal,{persist:rememberPat});
        prResult=await createGitHubPullRequestDirect({
          repo:repoVal,
          baseBranch:baseBranchVal,
          branch:branchVal,
          filePath:relPath,
          content:currentText,
          title:titleVal.trim(),
          body:bodyVal.trim(),
          token:patVal,
        });
        baselineText=currentText;
        onSaved?.({text:currentText,path:relPath});
        statusText=`Pull Request 已提交到 ${prResult.repo}！`;
        notify(`已向 ${prResult.repo} 提交 Pull Request #${prResult.number||''}。`);
      }catch(err){
        errorText=err?.message||String(err);
        statusText='';
        notify(errorText,{kind:'error'});
      }finally{
        busy=false;
        render();
      }
      return;
    }
    busy=true;errorText='';statusText='正在保存电路并提交到本地 Git…';render();
    const scopeArgs={library_id:target.library_id,cell_id:target.cell_id};
    try{
      if(currentText!==baselineText){
        const fileInfo=await bridge.request('read_file',{...scopeArgs,path:target.path});
        if(!fileInfo?.editable)throw Error('当前单元文件在本机节点上不可写，请检查本机仓库状态。');
        const saveRes=await bridge.request('execute',{
          operation:'save',
          args:{...scopeArgs,path:target.path,content:currentText,base_sha256:fileInfo.sha256},
          idempotency_key:'ed-save-'+crypto.randomUUID(),
        });
        const sState=saveRes?.receipt?.state||saveRes?.state||'unknown';
        if(!['complete','completed','succeeded'].includes(sState)){
          throw Error(`保存未确认完成（状态：${sState}）。`);
        }
        baselineText=currentText;
        onSaved?.({text:currentText,path:target.path});
      }

      const cur=await bridge.request('current',scopeArgs);
      let commitSha=cur?.base_commit||savedCommit;
      if(cur?.changes?.length){
        const commitRes=await bridge.request('execute',{
          operation:'commit',
          args:{...scopeArgs,base_commit:cur.base_commit,title:titleVal.trim(),body:bodyVal.trim()},
          idempotency_key:'ed-commit-'+crypto.randomUUID(),
        });
        const cState=commitRes?.receipt?.state||commitRes?.state||'unknown';
        if(!['complete','completed','succeeded'].includes(cState)){
          throw Error(`Git 提交未确认完成（状态：${cState}）。`);
        }
        commitSha=commitRes?.result?.commit||commitRes?.commit||(await bridge.request('current',scopeArgs))?.base_commit;
        savedCommit=commitSha;
      }

      statusText='正在推送分支并提交 GitHub Pull Request…';render();
      const parsedRepo=parseGitHubRepo(repoVal);
      const prArgs={
        ...scopeArgs,
        commit:commitSha,
        title:titleVal.trim(),
        body:bodyVal.trim(),
        action:'create',
        ...(branchVal?{branch:branchVal}:{}),
        ...(parsedRepo?{target_repo:parsedRepo.fullName,base_branch:baseBranchVal}:{}),
      };
      const prRes=await bridge.request('execute',{operation:'pr',args:prArgs,idempotency_key:'ed-pr-'+crypto.randomUUID()});
      const pState=prRes?.receipt?.state||prRes?.state||'unknown';
      if(!['complete','completed','succeeded'].includes(pState)){
        throw Error(`PR 提交未确认完成（状态：${pState}），请在「版本管理」核对回执。`);
      }
      prResult=prRes?.result?.pull_request||prRes?.result||prRes?.pull_request||prRes;
      statusText='Pull Request 已提交成功！';
      notify(`已为 ${fileBase} 提交 Pull Request。`);
    }catch(err){
      errorText=err?.message||String(err);
      statusText='';
      notify(errorText,{kind:'error'});
    }finally{
      busy=false;
      render();
    }
  }

  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('close',()=>dialog.remove());
  document.body.append(dialog);
  render();
  dialog.showModal();
  return dialog;
}
