import {cropOf,cropRect,titleOf,toggleStory,LIMITS} from './domain.mjs';
import QRCode from './vendor/qrcode/index.mjs';
const mk=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const add=(parent,...nodes)=>{parent.append(...nodes.filter(Boolean));return parent;};
const btn=(text,fn,cls='hx-btn',label)=>{const b=mk('button',cls,text);b.type='button';if(label)b.setAttribute('aria-label',label);b.addEventListener('click',fn);return b;};
const uid=()=>crypto.randomUUID().replaceAll('-','');
const fmt=s=>new Intl.DateTimeFormat(undefined,{day:'numeric',month:'short',timeZone:'UTC'}).format(new Date(s+'T12:00:00Z'));
const dur=n=>Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0');
const clone=x=>structuredClone(x);
const defaultCover=id=>({kind:'story',id,crop:cropOf()});
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
function safeURL(s){if(typeof s!=='string'||!s)return '';try{const u=new URL(s,location.href);return ['https:','http:','blob:'].includes(u.protocol)||/^data:image\/(jpeg|png|webp|avif);base64,/i.test(s)?u.href:'';}catch{return '';}}
function image(src,cls='',alt=''){const n=mk('img',cls);n.alt=alt;n.decoding='async';n.loading='lazy';const url=safeURL(src);if(url)n.src=url;return n;}
const cropRequests=new WeakMap();
function drawCrop(canvas,src,crop){const request={};cropRequests.set(canvas,request);const img=new Image();img.onload=()=>{if(!canvas.isConnected||cropRequests.get(canvas)!==request)return;const {x,y,size}=cropRect(img.naturalWidth,img.naturalHeight,crop);const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,x,y,size,size,0,0,canvas.width,canvas.height);};img.src=safeURL(src);}
function qrCanvas(link){const code=new QRCode(-1,1);code.addData(link);code.make();const n=code.getModuleCount(), scale=Math.max(3,Math.floor(280/(n+8)));const c=mk('canvas','hx-qr');c.width=c.height=(n+8)*scale;c.setAttribute('role','img');c.setAttribute('aria-label','QR code for highlight link');const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#13211e';for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(code.isDark(y,x))ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);return c;}
/** Mount on a single route container; use host profile card and router when integrating. */
const SMX = globalThis.StoryMotionX;
export function mountHighlights(root,service,{initialHighlightId,onExit=()=>{},includeProfileHeader=true}={}){
  root.classList.add('hx-root');let data={highlights:[],archived:[],stories:[],assets:[]},view='profile',draft=null,tab='Selected',crop=null,cropReturn='edit',menu=null,dialog=null,pending=false,error='',notice='',closed=false,loadGeneration=0,play=null,stopPlayer=()=>{},lastCommand=null,notifyTimer=0,pendingAction=null;
  const lookup=id=>data.stories.find(s=>s.id===id);
  const media=c=>c?.kind==='asset'?data.assets.find(a=>a.id===c.id):lookup(c?.id);
  const coverSrc=c=>{const m=media(c);return m?.poster|| (m?.kind==='video'?'':m?.src);};
  const availableArchive=()=>Array.isArray(data.archiveStoryIds)?data.archiveStoryIds.map(lookup).filter(Boolean):data.stories;
  const all=()=>[...data.highlights,...data.archived];
  const findH=id=>all().find(h=>h.id===id);
  const status=msg=>{notice=msg;clearTimeout(notifyTimer);notifyTimer=setTimeout(()=>{notice='';const n=root.querySelector('.hx-toast');if(n)n.remove();},3600);};
  const setError=e=>{error=e?.message||String(e);render();};
  function coverPicture(c,size=180){const el=mk('div','hx-cover');const src=coverSrc(c);if(src){const canvas=mk('canvas');canvas.width=canvas.height=size;drawCrop(canvas,src,c.crop);el.append(canvas);}else el.append(mk('span','hx-cover-empty','✦'));return el;}
  const go=(next)=>{error='';menu=null;dialog=null;view=next;render();};
  async function refresh(){const token=++loadGeneration;let next;try{next=await service.snapshot();}catch(e){if(!service.isOwner&&token===loadGeneration){data={highlights:[],archived:[],stories:[],assets:[]};play=null;view='profile';if(!closed)render();}throw e;}if(closed||token!==loadGeneration)return false;data=next;pendingAction=await service.pendingAction?.()||null;return true;}
  async function initialize(){pending=true;render();try{await refresh();if(!closed&&initialHighlightId){const h=findH(initialHighlightId);if(h?.status==='active')openPlayer(h);else status('Highlight unavailable.');}}catch(e){error=e.message;}finally{pending=false;if(!closed)render();}}
  async function recoverPending(){if(pending||closed||!service.recoverPending)return;pending=true;error='';render();try{const result=await service.recoverPending();await refresh();if(result)await service.acknowledgePending(result);pendingAction=null;draft=null;status('Highlight action recovered');go('profile');}catch(e){error=e.message;pendingAction=await service.pendingAction?.().catch(()=>null)||pendingAction;}finally{pending=false;render();}}
  async function loadArchive(){if(pending||!data.archiveCursor||!service.loadMoreArchive)return;pending=true;error='';render();try{const result=await service.loadMoreArchive(data.archiveCursor);if(closed)return;const byId=new Map(data.stories.map(s=>[s.id,s]));for(const s of result.stories)byId.set(s.id,s);data.stories=[...byId.values()];data.archiveStoryIds=[...new Set([...(data.archiveStoryIds||[]),...result.stories.map(s=>s.id)])];data.archiveCursor=result.cursor;}catch(e){error=e.message;}finally{pending=false;render();}}
  function begin(storyId){if(!service.isOwner||pending)return;if(pendingAction){status('Resolve the previous action using Recover action.');render();return;}draft={title:'Highlights',storyIds:[],cover:null,id:null,expectedVersion:null};if(storyId&&lookup(storyId))draft=toggleStory(draft,storyId);tab='Selected';lastCommand=null;go('pick');}
  function edit(h){if(!service.isOwner||pending)return;if(pendingAction){status('Resolve the previous action using Recover action.');render();return;}draft={id:h.id,expectedVersion:h.version,title:h.title,storyIds:[...h.storyIds],cover:clone(h.cover)};lastCommand=null;tab='Selected';go('edit');}
  function discard(){dialog={title:'Discard changes?',description:'Your unsaved highlight changes will be lost.',actions:[['Keep editing',()=>{dialog=null;render();}],['Discard',()=>{draft=null;lastCommand=null;go('profile');},'danger']]};render();}
  function back(){if(pending)return true;if(dialog){dialog=null;render();return true;}if(menu){menu=null;render();return true;}if(view==='crop'){crop=null;go(cropReturn);return true;}if(view==='player'){play=null;go('profile');return true;}if(view==='edit'&&!draft.id){go('pick');return true;}if(['edit','pick'].includes(view)){discard();return true;}if(view==='archive'){go('profile');return true;}onExit();return false;}
  function header(title,actions=[]){const h=mk('header','hx-bar');add(h,btn('‹',back,'hx-back','Back'),mk('h2','hx-heading',title),mk('div','hx-spacer'),...actions);return h;}
  let playerSource=null,playerSourceRect=null,playerSourceBg=null;
  function iconCover(h){const item=mk('div','hx-highlight');const b=btn('',()=>{if(!press.block){playerSource=b;try{const r=b.getBoundingClientRect();playerSourceRect={left:r.left,top:r.top,width:r.width,height:r.height};const c=b.querySelector('canvas');playerSourceBg=c?c.toDataURL('image/jpeg',0.6):null;}catch(_){playerSourceRect=null;playerSourceBg=null;}openPlayer(h);}press.block=false;},'hx-orb','View '+h.title);
    b.append(coverPicture(h.cover));const press={timer:0,x:0,y:0,block:false};const clear=()=>clearTimeout(press.timer);
    b.addEventListener('pointerdown',e=>{press.block=false;press.x=e.clientX;press.y=e.clientY;press.timer=setTimeout(()=>{if(service.isOwner){press.block=true;menu=h.id;render();}},500);});
    b.addEventListener('pointermove',e=>{if(Math.hypot(e.clientX-press.x,e.clientY-press.y)>12)clear();});
    for(const evt of ['pointerup','pointercancel','pointerleave'])b.addEventListener(evt,clear);
    b.addEventListener('contextmenu',e=>{if(service.isOwner){e.preventDefault();clear();press.block=true;menu=h.id;render();}});
    add(item,b,mk('span','hx-orb-title',h.title));if(service.isOwner)item.append(btn('···',()=>{menu=h.id;render();},'hx-overflow','Manage '+h.title));return item;
  }
  function profile(){const pane=mk('section','hx-profile');if(includeProfileHeader){const top=mk('header','hx-profile-top');const identity=mk('div','hx-profile-identity');add(identity,mk('span','hx-avatar','CX'),mk('div','hx-brand','CrushX'));add(top,identity,service.isOwner?btn('+ Create',()=>{menu='create';render();},'hx-primary'):null);pane.append(top);}
    const heading=mk('div','hx-section-title');add(heading,mk('h2',null,'Highlights'),service.isOwner?btn('Archive',()=>go('archive'),'hx-link'):null);pane.append(heading);
    const row=mk('div','hx-strip');if(service.isOwner){const item=mk('div','hx-highlight hx-new');add(item,btn('+',()=>begin(),'hx-orb hx-add','New highlight'),mk('span','hx-orb-title','New'));row.append(item);}
    for(const h of data.highlights)row.append(iconCover(h));pane.append(row);
    if(!data.highlights.length)pane.append(mk('p','hx-empty',service.isOwner?'Keep your favourite stories on your profile.':'No highlights to show.'));
    return pane;
  }
  function grid(stories){const grid=mk('div','hx-grid');for(const s of stories){const selected=draft.storyIds.includes(s.id),b=btn('',()=>{try{draft=toggleStory(draft,s.id);lastCommand=null;error='';render();}catch(e){setError(e);}},'hx-tile'+(selected?' is-on':''),'Select '+s.title);b.setAttribute('aria-pressed',selected);
    add(b,image(s.poster||s.src,'hx-thumb',''),mk('span','hx-date',fmt(s.date)),mk('span','hx-check',selected?'✓':'+'),mk('span','hx-time',dur(s.duration||5)));grid.append(b);}
    if(!stories.length)grid.append(mk('p','hx-empty','No stories in this view.'));return grid;}
  function pick(){const section=mk('section','hx-flow');const next=btn('Continue',()=>go('edit'),'hx-primary');next.disabled=!draft.storyIds.length||pending;add(section,header('Choose stories',[next]));const sub=mk('div','hx-sub');add(sub,mk('p',null,'Story archive'),mk('span','hx-count',draft.storyIds.length+' selected'));section.append(sub,grid(availableArchive()));if(data.archiveCursor)section.append(btn('Load more stories',loadArchive,'hx-tile-import'));if(service.importStory){const f=mk('input','hx-hidden');f.type='file';f.accept='image/jpeg,image/png,image/webp,image/avif';f.addEventListener('change',async()=>{if(!f.files[0])return;pending=true;render();try{await service.importStory(f.files[0]);await refresh();}catch(e){error=e.message;}finally{pending=false;render();}});section.append(f,btn('Import demo story',()=>f.click(),'hx-tile-import'));}return section;}
  function editPage(){const section=mk('section','hx-flow');const save=btn(pending?'Saving…':'Save',saveDraft,'hx-primary');save.disabled=pending||!draft.storyIds.length;section.append(header(draft.id?'Edit highlight':'New highlight',[save]));
    const form=mk('div','hx-edit-card');const cv=btn('',()=>startCrop(),'hx-cover-action','Edit cover');cv.append(coverPicture(draft.cover,420));const name=mk('input','hx-title-input');name.value=draft.title;name.maxLength=320;name.placeholder='Highlight name';name.id='hx-name';name.addEventListener('input',()=>{draft.title=name.value;lastCommand=null;});name.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();saveDraft();}});
    const label=mk('label','hx-label','Highlight name');label.htmlFor='hx-name';const fields=mk('div','hx-fields');add(fields,label,name,btn('Change cover',()=>startCrop(),'hx-link'));add(form,cv,fields);section.append(form);
    const tabs=mk('div','hx-tabs');for(const k of ['Selected','Story archive']){const b=btn(k,()=>{tab=k;render();},'hx-tab '+(tab===k?'active':''));b.setAttribute('aria-pressed',tab===k);tabs.append(b);}section.append(tabs);
    section.append(grid(tab==='Selected'?draft.storyIds.map(lookup).filter(Boolean):availableArchive()));if(tab!=='Selected'&&data.archiveCursor)section.append(btn('Load more stories',loadArchive,'hx-tile-import'));return section;
  }
  function startCrop(){if(!draft.storyIds.length||pending)return;crop=clone(draft.cover||defaultCover(draft.storyIds[0]));cropReturn='edit';go('crop');}
  function cropPage(){const section=mk('section','hx-flow');const apply=btn('Use cover',()=>{draft.cover=clone(crop);lastCommand=null;crop=null;go(cropReturn);},'hx-primary');apply.disabled=pending;section.append(header('Cover studio',[apply]));
    const studio=mk('div','hx-studio');const preview=coverPicture(crop,512);preview.classList.add('hx-crop-preview');preview.setAttribute('aria-label','Cover crop preview');preview.style.touchAction='none';let points=new Map(),lastDist=0;const repaint=()=>{const c=preview.querySelector('canvas');if(c)drawCrop(c,coverSrc(crop),crop.crop);zoom.value=String(crop.crop.zoom);};
    preview.addEventListener('pointerdown',e=>{preview.setPointerCapture(e.pointerId);points.set(e.pointerId,{x:e.clientX,y:e.clientY});if(points.size===2){let [a,b]=points.values();lastDist=Math.hypot(a.x-b.x,a.y-b.y);}});
    preview.addEventListener('pointermove',e=>{const last=points.get(e.pointerId);if(!last)return;points.set(e.pointerId,{x:e.clientX,y:e.clientY});if(points.size===2){const [a,b]=points.values(),dist=Math.hypot(a.x-b.x,a.y-b.y);if(lastDist>0)crop.crop.zoom=clamp(crop.crop.zoom*dist/lastDist,1,4);lastDist=dist;}else{crop.crop.x=clamp(crop.crop.x-(e.clientX-last.x)/preview.clientWidth/crop.crop.zoom,0,1);crop.crop.y=clamp(crop.crop.y-(e.clientY-last.y)/preview.clientHeight/crop.crop.zoom,0,1);}repaint();});
    for(const e of ['pointerup','pointercancel','lostpointercapture'])preview.addEventListener(e,ev=>{points.delete(ev.pointerId);lastDist=0;});
    const zoom=mk('input');zoom.type='range';zoom.min=1;zoom.max=4;zoom.step=.05;zoom.value=String(crop.crop.zoom);zoom.setAttribute('aria-label','Cover zoom');zoom.addEventListener('input',()=>{crop.crop.zoom=Number(zoom.value);repaint();});
    const controls=mk('div','hx-zoom');add(controls,mk('span',null,'Zoom'),zoom,btn('Reset',()=>{crop.crop=cropOf();repaint();},'hx-link'));
    add(studio,preview,mk('p','hx-hint','Drag to position • pinch or slide to zoom'),controls);section.append(studio);
    const source=mk('div','hx-source');const file=mk('input','hx-hidden');file.type='file';file.accept='image/jpeg,image/png,image/webp,image/avif';
    file.addEventListener('change',async()=>{if(!file.files[0])return;const f=file.files[0];pending=true;render();try{const a=await service.uploadCover(f);if(closed)return;await refresh();crop={kind:'asset',id:a.id,crop:cropOf()};}catch(e){error=e.message;}finally{pending=false;if(!closed)render();}});
    add(source,file,btn(pending?'Uploading…':'＋ Gallery',()=>{if(!pending)file.click();},'hx-gallery'));
    for(const id of draft.storyIds){const s=lookup(id);if(!s)continue;const b=btn('',()=>{if(!pending){crop=defaultCover(id);render();}},'hx-source-tile'+(crop.kind==='story'&&crop.id===id?' selected':''),'Cover from '+s.title);b.append(image(s.poster||s.src,'',''));source.append(b);}section.append(source);return section;
  }
  async function execute(command,message,after,keepDraft=false){if(pending||closed)return;pending=true;error='';render();let committed=false;
    try {const result=await service.mutate(command);committed=true;if(closed)return;await refresh();if(closed)return;await service.acknowledgePending?.(result);pendingAction=null;lastCommand=null;status(message);after();}
    catch(e){if(closed)return;pendingAction=await service.pendingAction?.().catch(()=>null)||null;error=committed?'Saved, but refresh failed. Retry refresh before making further changes.':e.message;if(keepDraft&&!committed&&e.code==='CONFLICT'&&draft?.id){dialog={title:'Highlight changed',description:'Another device edited this collection. Your draft is still here. Review the latest version before saving.',actions:[['Keep draft',()=>{dialog=null;render();}],['Review latest',reviewConflict,'primary']]};}else if(!keepDraft&&!committed&&!pendingAction)dialog={title:'Could not complete action',description:error,actions:[['Cancel',()=>{dialog=null;error='';render();}],['Retry',()=>execute(command,message,after),'primary']]};}
    finally{pending=false;if(!closed)render();}
  }
  async function reviewConflict(){const mine=clone(draft);dialog=null;pending=true;render();try{await refresh();const latest=findH(mine.id);if(!latest||latest.status!=='active'){error='The original highlight is no longer active. Your draft is still here.';return;}dialog={title:'Review latest revision',description:'Server now has '+latest.title+' ('+latest.storyIds.length+' stories). Your draft is '+mine.title+' ('+mine.storyIds.length+' stories). Choose whether to load the server version or intentionally update it with your draft.',actions:[['Keep editing draft',()=>{dialog=null;render();}],['Load server version',()=>{dialog=null;edit(latest);}],['Use my draft on latest',()=>{draft={...mine,expectedVersion:latest.version};lastCommand=null;dialog=null;error='';render();},'primary']]};}catch(e){error=e.message;}finally{pending=false;render();}}
  function saveDraft(){if(pending||!draft)return;let title;try{title=titleOf(draft.title);if(!draft.storyIds.length)throw Error('Select at least one story.');}catch(e){setError(e);return;}
    const payload={type:draft.id?'update':'create',...(draft.id?{id:draft.id,expectedVersion:draft.expectedVersion}:{}),title,storyIds:[...draft.storyIds],cover:clone(draft.cover)};
    const signature=JSON.stringify(payload);if(lastCommand?.signature!==signature)lastCommand={signature,command:{...payload,requestId:uid()}};
    execute(lastCommand.command,draft.id?'Highlight updated':'Highlight created',()=>{draft=null;go('profile');},true);
  }
  function operation(h,type){if(pendingAction){dialog=null;menu=null;status('Resolve the previous action using Recover action.');render();return;}const messages={archive:'Highlight archived',restore:'Highlight restored',delete:'Highlight deleted'};const previous=view;const command={type,id:h.id,expectedVersion:h.version,requestId:uid()};menu=null;dialog=null;execute(command,messages[type],()=>go(previous==='archive'?'archive':'profile'));}
  function confirmOperation(h,type){menu=null;dialog={title:type==='delete'?'Delete highlight?':'Archive highlight?',description:type==='delete'?'The collection will be removed. Its original stories remain in your archive.':'This removes the collection from your profile. You can restore it later.',actions:[['Cancel',()=>{dialog=null;render();}],[type==='delete'?'Delete':'Archive',()=>operation(h,type),type==='delete'?'danger':'primary']]};render();}
  function archive(){const s=mk('section','hx-flow');s.append(header('Archived highlights'));for(const h of data.archived){const row=mk('div','hx-archive-row');add(row,coverPicture(h.cover),mk('span',null,h.title),mk('div','hx-spacer'),btn('Restore',()=>operation(h,'restore'),'hx-primary'),btn('Delete',()=>confirmOperation(h,'delete'),'hx-link'));s.append(row);}if(!data.archived.length)s.append(mk('p','hx-empty','No archived highlights.'));return s;}
  async function share(h,action){menu=null;render();try{const link=service.link(h.id);if(action==='qr'){dialog={title:'Share highlight',description:service.isDemo?'Demo links work only where this local demo and its saved data are available.':'Only people allowed to view the stories can open this link.',extra:()=>add(mk('div','hx-qr-wrap'),qrCanvas(link),mk('p','hx-qr-link',link)),actions:[['Copy link',()=>share(h,'copy'),'primary'],['Done',()=>{dialog=null;render();}]]};render();return;}
    if(action==='copy'){await service.copyLink(link);status('Link copied');}
    if(action==='external')status(await service.shareExternal({link,title:h.title})||'Share sheet opened.');
    if(action==='send'){if(!service.sendTo)throw Error('Connect CrushX Messages to send directly. Use Copy link or system sharing for this demo.');await service.sendTo({link,title:h.title,id:h.id});}
    dialog=null;render();}catch(e){setError(e);}}
  let playerController=null;
  function motionSurface(id){
    const s=lookup(id);if(!s||!SMX)return null;
    try{
      const n=document.createElement('div');n.className='smx-story-surface';
      const img=document.createElement('img');
      img.src=s.kind==='video'?(safeURL(s.poster)||''):safeURL(s.src)||'';
      img.alt='';img.decoding='async';
      n.appendChild(img);return n;
    }catch(_){return null;}
  }
  function motionReadiness(id){
    const s=lookup(id);if(!s||!SMX)return true;
    const url=s.kind==='video'?(safeURL(s.poster)||''):safeURL(s.src)||'';
    if(!url)return true;
    return new Promise(resolve=>{const probe=new Image();const done=()=>resolve(true);probe.onload=done;probe.onerror=done;try{probe.src=url;}catch(_){return done();}if(probe.complete)done();});
  }
  function openPlayer(h){if(!h.storyIds.length){status('No available stories in this highlight.');render();return;}play={id:h.id,index:0,elapsed:0,paused:false};go('player');
    try{
      const target=root.querySelector('.hx-player')||root;
      const settings=SMX?SMX.getSettings((globalThis.getState&&globalThis.getState().currentUserId)||'me'):null;
      if(SMX&&settings&&settings.style!=='classic'&&!SMX.resolveReduced(settings,globalThis.window||window)){
        playerController&&playerController.openShared({source:playerSource,sourceRect:playerSourceRect,sourceBackground:playerSourceBg,target});
      }
    }catch(_){/* opening fallback lives in the engine */}
  }
  function advance(delta){const h=findH(play?.id);if(!h)return go('profile');const next=play.index+delta;if(next>=h.storyIds.length){const hIndex=data.highlights.findIndex(x=>x.id===h.id);if(data.highlights[hIndex+1]?.storyIds.length)return openPlayer(data.highlights[hIndex+1]);play=null;return go('profile');}play.index=Math.max(0,next);play.videoTime=0;play.elapsed=0;play.paused=false;render();}
  function player(){const h=findH(play?.id),s=lookup(h?.storyIds[play.index]);if(!s){return add(mk('section','hx-player'),btn('Close',back,'hx-primary'),mk('p',null,'Story unavailable.'));}
    const session=play;const storyIndex=play.index;const p=mk('section','hx-player');const progress=mk('div','hx-progress');const bars=h.storyIds.map((_,i)=>{const n=mk('div','hx-segment'),f=mk('i');f.style.width=i<play.index?'100%':'0%';n.append(f);progress.append(n);return f;});
    const top=mk('div','hx-player-top');add(top,coverPicture(h.cover),mk('strong',null,h.title),mk('span','hx-player-date',fmt(s.date)),mk('div','hx-spacer'),btn('×',back,'hx-player-btn','Close viewer'));
    const stage=mk('div','hx-stage');let v;
    if(s.kind==='video'){v=mk('video');v.src=safeURL(s.src);v.poster=safeURL(s.poster);v.playsInline=true;v.preload='metadata';v.autoplay=!play.paused&&!dialog&&!menu;v.controls=false;v.addEventListener('loadedmetadata',()=>{if(play===session&&play.index===storyIndex&&Number.isFinite(session.videoTime))v.currentTime=Math.min(session.videoTime,v.duration||session.videoTime);});stage.append(v);v.addEventListener('ended',()=>{if(play&&view==='player')advance(1);});v.addEventListener('error',()=>{if(play&&view==='player'){play.paused=true;stage.append(btn('Skip unavailable video',()=>advance(1),'hx-primary'));}});if(v.autoplay)v.play().catch(()=>{if(play&&view==='player'){play.paused=true;stage.append(btn('Play video',()=>{v.play().then(()=>{play.paused=false;}).catch(()=>{});},'hx-primary'));}});}
    else{const img=image(s.src,'hx-player-media',s.title);img.loading='eager';img.addEventListener('error',()=>{if(play&&view==='player'){play.paused=true;stage.append(btn('Skip unavailable story',()=>advance(1),'hx-primary'));}});stage.append(img);}
    const controls=mk('div','hx-player-controls');add(controls,btn('Previous',()=>advance(-1),'hx-player-btn'),btn(play.paused?'Play':'Pause',()=>{play.paused=!play.paused;if(v){if(play.paused)v.pause();else v.play().catch(()=>{play.paused=true;});}controls.children[1].textContent=play.paused?'Play':'Pause';},'hx-player-btn'),btn('Next',()=>advance(1),'hx-player-btn'),btn('Share',()=>share(h,'external'),'hx-player-btn'));
    add(p,progress,top,stage,controls);
    let down=null,held=false,holdTimer=0,priorPause=false;
    stage.addEventListener('pointerdown',e=>{if(e.target.closest('button'))return;if(playerController&&down&&e.pointerId!==undefined)playerController.addPointer(e.pointerId,e.clientX,e.clientY);down={x:e.clientX,y:e.clientY};held=false;priorPause=play.paused;stage.setPointerCapture(e.pointerId);holdTimer=setTimeout(()=>{held=true;play.paused=true;v?.pause();},240);if(playerController)playerController.beginGesture({pointerId:e.pointerId,clientX:e.clientX,clientY:e.clientY,time:Date.now()});});
    stage.addEventListener('pointermove',e=>{if(playerController&&down)playerController.moveGesture({pointerId:e.pointerId,clientX:e.clientX,clientY:e.clientY,time:Date.now()});});
    const finishGesture=e=>{clearTimeout(holdTimer);if(!down)return;const dx=e.clientX-down.x,dy=e.clientY-down.y;const pointerId=e.pointerId;down=null;if(held){play.paused=priorPause;if(v&&!play.paused)v.play().catch(()=>{play.paused=true;});if(playerController)playerController.cancelGesture('hold');return;}
      const release=()=>{if(playerController)playerController.releaseGesture({pointerId,clientX:e.clientX,clientY:e.clientY,time:Date.now()});};
      if(Math.abs(dx)>55&&Math.abs(dx)>Math.abs(dy))release();
      else if(dy>70&&Math.abs(dy)>Math.abs(dx)){if(playerController)playerController.cancelGesture('vertical');back();}
      else if(Math.abs(dx)<15&&Math.abs(dy)<15){if(playerController)playerController.cancelGesture('tap');advance(e.clientX<stage.getBoundingClientRect().left+stage.clientWidth*.36?-1:1);}
      else release();};
    stage.addEventListener('pointerup',finishGesture);
    const cancelGestureEvent=()=>{clearTimeout(holdTimer);down=null;if(held&&play)play.paused=priorPause;if(playerController)playerController.cancelGesture('pointer-cancel');};
    stage.addEventListener('pointercancel',cancelGestureEvent);
    // Window fallback: if the pointer is released over an element outside the
    // stage subtree (scrub layer, controls, or a lost capture), the gesture
    // must still end exactly once. Guarded for the headless DOM harness.
    const motionWindow=(globalThis&&globalThis.window)||null;
    if(motionWindow&&motionWindow.addEventListener){
      motionWindow.addEventListener('pointerup',finishGesture);
      motionWindow.addEventListener('pointercancel',cancelGestureEvent);
    }
    if(SMX){
      try{
        playerController=SMX.createController({
          document,window,host:p,
          getStyle:()=>SMX.getSettings((globalThis.getState&&globalThis.getState().currentUserId)||'me').style,
          getReduced:()=>SMX.resolveReduced(SMX.getSettings((globalThis.getState&&globalThis.getState().currentUserId)||'me'),window),
          getHaptics:()=>SMX.getSettings((globalThis.getState&&globalThis.getState().currentUserId)||'me').haptics!==false,
          canCommit:dir=>dir>0?true:play.index>0,
          renderFrom:()=>motionSurface(h.storyIds[play.index]),
          renderTo:dir=>motionSurface(h.storyIds[play.index+dir]),
          onCommit:dir=>advance(dir),
          readiness:dir=>motionReadiness(h.storyIds[play.index+dir]),
          onDismiss:()=>back(),
          onVerticalMove:()=>{},
          onVerticalRelease:()=>({committed:false,dismissed:false}),
          onMultiTouch:()=>{},
          overlayParent:document.body
        });
      }catch(_){playerController=null;}
    }
    globalThis.__hxPlayerController = playerController; // QA/test handle for motion verification
    let raf=0,prior=performance.now(),duration=clamp(s.duration||5,1,60)*1000;
    const tick=now=>{if(!play||view!=='player'||closed)return;const delta=Math.min(now-prior,150);prior=now;if(!play.paused&&!document.hidden&&!dialog&&!menu){if(v){if(Number.isFinite(v.duration)&&v.duration>0)bars[play.index].style.width=clamp(v.currentTime/v.duration*100,0,100)+'%';}else{play.elapsed+=delta;bars[play.index].style.width=Math.min(100,play.elapsed/duration*100)+'%';if(play.elapsed>=duration){advance(1);return;}}}raf=requestAnimationFrame(tick);};raf=requestAnimationFrame(tick);
    const visibility=()=>{if(v){if(document.hidden||dialog||menu)v.pause();else if(!play?.paused)v.play().catch(()=>{});}prior=performance.now();};document.addEventListener('visibilitychange',visibility);visibility();
    stopPlayer=()=>{cancelAnimationFrame(raf);clearTimeout(holdTimer);try{playerController&&playerController.destroy();}catch(_){}playerController=null;globalThis.__hxPlayerController=null;document.removeEventListener('visibilitychange',visibility);if(v){if(play===session&&session.index===storyIndex)session.videoTime=v.currentTime;v.pause();v.removeAttribute('src');v.load();}};
    return p;
  }
  function overlay(){const o=mk('div','hx-overlay');const sheet=mk('section','hx-sheet');sheet.setAttribute('role','dialog');sheet.setAttribute('aria-modal','true');const title=dialog?.title||(menu==='create'?'Create':'Manage highlight');add(sheet,mk('div','hx-handle'),mk('h2',null,title));
    if(dialog){if(dialog.description)sheet.append(mk('p','hx-description',dialog.description));if(dialog.extra)sheet.append(dialog.extra());for(const [label,run,style]of dialog.actions){const b=btn(label,run,'hx-menu-item '+(style||''));b.disabled=pending;sheet.append(b);}}
    else if(menu==='create'){sheet.append(btn('＋   New highlight',()=>begin(),'hx-menu-item primary'));}
    else {const h=findH(menu);if(h){const items=[['Edit highlight',()=>edit(h)],['Archive highlight',()=>confirmOperation(h,'archive')],['Send to…',()=>share(h,'send')],['Copy link',()=>share(h,'copy')],['Show QR code',()=>share(h,'qr')],['Share to…',()=>share(h,'external')],['Delete highlight',()=>confirmOperation(h,'delete'),'danger']];for(const [label,fn,cls]of items)sheet.append(btn(label,fn,'hx-menu-item '+(cls||'')));}}
    sheet.append(btn('Close',()=>{dialog=null;menu=null;render();},'hx-menu-item hx-cancel'));o.append(sheet);o.addEventListener('click',e=>{if(e.target===o&&!pending){dialog=null;menu=null;render();}});return o;
  }
  function render(){if(closed)return;stopPlayer();stopPlayer=()=>{};const active=root.querySelector('.hx-strip')?.scrollLeft||0;root.replaceChildren();
    root.classList.toggle?.('hx-expanded',!includeProfileHeader&&view!=='profile');
    const pane=view==='pick'?pick():view==='edit'?editPage():view==='crop'?cropPage():view==='archive'?archive():view==='player'?player():profile();root.append(pane);if(view==='profile'&&root.querySelector('.hx-strip'))root.querySelector('.hx-strip').scrollLeft=active;
    if(pending||menu||dialog)pane.inert=true;
    if(pending){const loading=mk('div','hx-loading','Working…');loading.setAttribute('role','status');root.append(loading);}
    if(error){const err=mk('div','hx-error');err.setAttribute('role','alert');add(err,mk('span',null,error),btn('Dismiss',()=>{error='';render();},'hx-link'));if(view==='profile')err.append(btn('Refresh',initialize,'hx-link'));root.append(err);}
    if(pendingAction&&!pending&&!dialog&&!menu){const recovery=mk('div','hx-recovery');add(recovery,mk('span',null,'A previous highlight action needs confirmation.'),btn('Recover action',recoverPending,'hx-primary'));root.append(recovery);}
    if(menu||dialog)root.append(overlay());if(notice){const n=mk('div','hx-toast',notice);n.setAttribute('role','status');root.append(n);}
  }
  const key=e=>{if(e.key==='Escape'){e.preventDefault();back();}if(view==='player'&&!dialog){if(e.key==='ArrowLeft')advance(-1);if(e.key==='ArrowRight')advance(1);}};
  root.addEventListener('keydown',key);initialize();
  return {back,begin,refresh:async()=>{if(await refresh())render();},destroy(){closed=true;++loadGeneration;clearTimeout(notifyTimer);stopPlayer();service.destroy?.();root.removeEventListener('keydown',key);root.replaceChildren();}};
}
