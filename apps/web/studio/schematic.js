// Adapter for the pinned RNL 0.6.6 document component. The host owns layout, startup, commands, and project loading.
import {startI18n} from '../vendor/rnl-viewer/i18n.js';
import {loadShell} from '../vendor/rnl-viewer/shell.js';
import {load,save,startSettings} from '../vendor/rnl-viewer/util.js';
import {startPool} from '../vendor/rnl-viewer/pool.js';
import {setBackground} from '../vendor/rnl-viewer/background.js';
import {modal} from '../vendor/rnl-viewer/dialog.js';
import {gridState,setGrid} from '../vendor/rnl-viewer/grid.js';
import {startFlylines} from '../vendor/rnl-viewer/flylines.js';
import {setHoverNames} from '../vendor/rnl-viewer/hover.js';
import {setIndexHeight,setPane,setProblems,setProblemsHeight,setShowFailed,setSidebar,setSidebarWidth,phone,lowPhone} from '../vendor/rnl-viewer/panels.js';
import {current,doc,path,selected} from '../vendor/rnl-viewer/state.js';
import {dirtyPaths,unappliedPaths} from '../vendor/rnl-viewer/edits.js';
import {note} from '../vendor/rnl-viewer/editor.js';
import '../vendor/rnl-viewer/ic-selection-bridge.js';
import '../vendor/rnl-viewer/comment-files.js';
import '../vendor/rnl-viewer/comment-float.js';
import {setOpenCommentFilesDirectly} from '../vendor/rnl-viewer/comment-bar.js';
import {paintCommentMarks,startCommentMarks} from '../vendor/rnl-viewer/comment-marks.js';
import {startComments} from '../vendor/rnl-viewer/comments.js';
import {startCommentActions} from '../vendor/rnl-viewer/comment-actions.js';
import {command,isChecked,isEnabled,startStudioCommands} from './rnl-commands.js';
import {registerCommentMarksPainter,repaintCommentMarks} from './rnl-shims.js';
import {resolveEffectiveOnboardingPrefs} from './onboarding-prefs.js';
import {mountStudioMenuBar} from './menubar.js';

let started;
export function startSchematic(){return started ||= start();}
async function start(){
  const shell=await loadShell();await startSettings(shell);
  // Load RNL UI locale asynchronously so locale JSON never blocks schematic compilation/first paint.
  void startI18n(shell,load('language',null),value=>save('language',value)).then(unavailable=>{if(unavailable)note(unavailable,12000);}).catch(()=>{});
  setBackground(load('background','light'));
  setSidebarWidth(load('sidebar-width',300));setProblemsHeight(load('problems-height',180));
  const effectivePrefs=resolveEffectiveOnboardingPrefs();
  const hideSidebarByDefault=phone.matches||effectivePrefs.agentMode==='mcp';
  setSidebar(hideSidebarByDefault?false:load('sidebar-shown',true));setProblems(lowPhone.matches?false:load('problems-shown',true),!lowPhone.matches);
  setPane(load('side-pane','files'));setShowFailed(load('show-failed',true));setIndexHeight(load('index-height',260));
  setGrid({shown:load('grid-shown',true),style:load('grid-style','dots'),spacing:load('grid-spacing','auto'),major:load('grid-major',5),axes:load('grid-axes',false)});setHoverNames(load('hover-names',true));
  startFlylines();
  startCommentMarks();
  registerCommentMarksPainter(paintCommentMarks);
  window.addEventListener('comments-changed',repaintCommentMarks);
  startComments();
  startCommentActions();
  setOpenCommentFilesDirectly(load('open-comment-files',false)===true,{persist:false});
  startStudioCommands();
  await startPool();
  const menuBar=mountStudioMenuBar({
    bar:document.getElementById('menubar'),
    runCommand:command,
    isChecked,
    isEnabled,
    isModalOpen:modal,
  });
  menuBar.show(true);
  document.getElementById('sidebar').addEventListener('contextmenu',event=>{if(!event.target.closest('input,textarea,select,[contenteditable]'))event.preventDefault();});
  window.viewer={
    get doc(){return doc;},
    get level(){return current;},
    get path(){return path.map(step=>({...step}));},
    get selected(){return selected;},
    get comments(){return doc?.levels?.[current]?.comments||[];},
    command,
    checked:isChecked,
    get grid(){return gridState();},
    menuBar:menuBar.show,
    get edits(){return {unsaved:dirtyPaths(),unapplied:unappliedPaths()};},
  };
}
