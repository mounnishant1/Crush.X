import {mountHighlights} from './highlights-ui.mjs';
import {createHttpHighlightsService} from './http-service.mjs';
/** Opt-in host integration for the existing browser-preview branch.
 * Never derive a live identity from sample getState()/currentUser()/appProfileUserId.
 */
export function installProfileBridge({doc=document,Observer=MutationObserver,makeService=createHttpHighlightsService,mount=mountHighlights}={}){
 let config=null,slot=null,controller=null,generation=0,destroyed=false,scheduled=false;
 function cleanup(){generation++;controller?.destroy();controller=null;}
 function unavailable(node,message='Highlights needs the authenticated Story service. Sample profiles are not live accounts.'){node.replaceChildren();const h=doc.createElement('h2');h.textContent='Highlights';const p=doc.createElement('p');p.textContent=message;node.append(h,p);}
 async function synchronize(force=false){
  if(destroyed)return;const next=doc.querySelector('[data-crushx-highlights-slot]');if(next===slot&&!force)return;
  cleanup();slot=next;if(!slot)return;const current=slot,token=generation;
  if(!config){unavailable(current);return;}
  try{
   const context=await config.resolveAuthenticatedProfile();
   if(destroyed||token!==generation||current!==slot)return;
   if(context?.verified!==true||!context.actorId||!context.ownerId){unavailable(current);return;}
   const service=makeService({...config.serviceOptions,...context,isCurrent:()=>!destroyed&&token===generation&&current===slot&&config.isCurrent(context)});
   controller=mount(current,service,{includeProfileHeader:false,initialHighlightId:context.initialHighlightId,onExit:()=>{}});
  }catch{if(!destroyed&&token===generation)unavailable(current,'Highlights unavailable. Check your connection and sign in again.');}
 }
 function schedule(){if(scheduled||destroyed)return;scheduled=true;queueMicrotask(()=>{scheduled=false;synchronize();});}
 const obs=new Observer(schedule);obs.observe(doc.documentElement,{subtree:true,childList:true});
 const visibility=()=>{if(!doc.hidden&&controller)controller.refresh().catch(()=>{});};doc.addEventListener('visibilitychange',visibility);
 schedule();
 return {
  configure(next){if(typeof next?.resolveAuthenticatedProfile!=='function'||typeof next.isCurrent!=='function')throw Error('Verified profile context provider and session generation check required.');config=next;return synchronize(true);},
  contextChanged(){return synchronize(true);},
  logout(){config=null;return synchronize(true);},
  begin(storyId){return controller?.begin(storyId);},
  back(){return controller?.back()||false;},
  refresh(){return controller?.refresh();},
  destroy(){destroyed=true;cleanup();obs.disconnect();doc.removeEventListener('visibilitychange',visibility);slot?.replaceChildren();slot=null;}
 };
}
if(typeof document!=='undefined'&&typeof MutationObserver!=='undefined'){
 const bridge=installProfileBridge();Object.defineProperty(window,'CrushXHighlights',{value:bridge,configurable:true});
}
