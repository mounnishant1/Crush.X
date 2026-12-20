/** Framework-neutral Highlights rules. Call inside a transaction with trusted auth/relation/media data. */
export const LIMITS = Object.freeze({title: 40, stories: 100, highlights: 100, receipts: 1000});
export class HighlightError extends Error {
  constructor(code, message) { super(message); this.name = 'HighlightError'; this.code = code; }
}
const fail = (code, msg) => { throw new HighlightError(code,msg); };
const idOK = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const assertID = (v,label='ID') => idOK(v) ? v : fail('INVALID', 'Invalid '+label);
const finite = (v,min,max) => typeof v==='number' && Number.isFinite(v) && v>=min && v<=max;
const clamp = (v,min,max) => Math.min(max,Math.max(min,v));
const clone = v => structuredClone(v);
const find = (array,id) => array.find(x=>x.id===id);
const detail = (state,id) => find(state.highlights,id);
const stable = v => Array.isArray(v) ? '['+v.map(stable).join(',')+']' :
  v && typeof v==='object' ? '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}' : JSON.stringify(v);
export function emptyState() { return {highlights:[], receipts:[]}; }
export function titleOf(value) {
  if (typeof value !== 'string') fail('TITLE','Enter a title.');
  const title=value.trim().normalize('NFC');
  const length=[...new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(title)].length;
  if (!length || length>LIMITS.title || value.length>320 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(title)) fail('TITLE','Use 1–40 characters without control characters.');
  return title;
}
export function cropOf(value={x:0.5,y:0.5,zoom:1}) {
  if (!value || !finite(value.x,0,1)||!finite(value.y,0,1)||!finite(value.zoom,1,4)) fail('CROP','Invalid cover crop.');
  return {x:value.x,y:value.y,zoom:value.zoom};
}
/** Square crop in normalized image space. Center clamp means no blank edges when panning. */
export function cropRect(width,height,crop) {
  if (!finite(width,1,100000)||!finite(height,1,100000)) fail('CROP','Invalid image dimensions.');
  const c=cropOf(crop), side=Math.min(width,height)/c.zoom;
  return {x:clamp(c.x*width-side/2,0,width-side),y:clamp(c.y*height-side/2,0,height-side),size:side};
}
export function eligibleStory(story,owner) {
  return !!story && story.ownerId===owner && ['active','archived'].includes(story.status) &&
    story.mediaStatus==='ready' && story.retained===true && ['public','followers','closeFriends','private'].includes(story.audience);
}
function selectedStories(ids,owner,stories) {
  if(!Array.isArray(ids)||ids.length<1||ids.length>LIMITS.stories||new Set(ids).size!==ids.length) fail('SELECTION','Select 1–100 unique stories.');
  ids.forEach(id=>{assertID(id,'story'); if(!eligibleStory(find(stories,id),owner))fail('STORY_UNAVAILABLE','One or more stories are unavailable. Refresh your archive.');});
  return [...ids];
}
function coverOf(cover,selected,owner,assets) {
  if(!cover) return {kind:'story',id:selected[0],crop:cropOf()};
  const id=assertID(cover.id,'cover'),crop=cropOf(cover.crop);
  if(cover.kind==='story'&&selected.includes(id))return {kind:'story',id,crop};
  const asset=find(assets,id);
  if(cover.kind==='asset'&&asset?.ownerId===owner&&asset.status==='ready'&&asset.kind==='highlight-cover')return {kind:'asset',id,crop};
  fail('COVER','Select an available story or uploaded cover.');
}
function ownerRecord(state,owner,id) {
  const h=detail(state,assertID(id,'highlight'));
  if (!h || h.ownerId!==owner || h.status==='deleted') fail('NOT_FOUND','Highlight not found.');
  return h;
}
function checkVersion(h,version) {
  if(!Number.isSafeInteger(version)||h.version!==version) fail('CONFLICT','This highlight has changed. Refresh and try again.');
}
/**
 * Pure command reducer; returns a new state + receipt. Actor MUST come from verified session.
 * Commit state & receipt atomically; enforce database uniqueness per (actorId,requestId).
 * Demo receipt window is bounded, so production needs its own durable retention policy.
 */
export function applyCommand(state, context, command) {
  const actor=assertID(context.actorId,'account');
  if(!Number.isSafeInteger(context.now)||context.now<0)fail('INVALID','Invalid server time.');
  const {stories=[],assets=[]}=context;
  const requestId=assertID(command.requestId,'request');
  const fingerprint=stable(command);
  const previous=state.receipts.find(r=>r.actor===actor&&r.requestId===requestId);
  if(previous) {
    if(previous.fingerprint!==fingerprint)fail('IDEMPOTENCY','Request ID already used.');
    return {state,result:clone(previous.result),replayed:true};
  }
  const next=clone(state);
  let h;
  if(command.type==='create') {
    const id=assertID(context.newId,'generated highlight ID');
    if(detail(next,id))fail('CONFLICT','Duplicate highlight ID.');
    if(next.highlights.filter(x=>x.ownerId===actor&&x.status!=='deleted').length>=LIMITS.highlights)fail('LIMIT','Highlight limit reached.');
    const storyIds=selectedStories(command.storyIds,actor,stories);
    h={id,ownerId:actor,title:titleOf(command.title),storyIds,cover:coverOf(command.cover,storyIds,actor,assets),status:'active',version:1,createdAt:context.now,updatedAt:context.now};
    next.highlights.push(h);
  } else {
    h=ownerRecord(next,actor,command.id); checkVersion(h,command.expectedVersion);
    switch(command.type) {
      case 'update': {
        if(h.status!=='active')fail('CONFLICT','Restore the highlight before editing.');
        h.storyIds=selectedStories(command.storyIds,actor,stories);
        h.title=titleOf(command.title);
        h.cover=coverOf(command.cover,h.storyIds,actor,assets);
        break;
      }
      case 'archive': if(h.status!=='active')fail('CONFLICT','Highlight is not active.'); h.status='archived';break;
      case 'restore': {
        if(h.status!=='archived')fail('CONFLICT','Highlight is not archived.');
        h.storyIds=selectedStories(h.storyIds.filter(id=>eligibleStory(find(stories,id),actor)),actor,stories);
        try{h.cover=coverOf(h.cover,h.storyIds,actor,assets);}catch{h.cover=coverOf(null,h.storyIds,actor,assets);}
        h.status='active';break;
      }
      case 'delete': h.status='deleted';h.storyIds=[];h.cover=null;h.title='';break;
      default: fail('INVALID','Unknown highlight action.');
    }
    h.version++;h.updatedAt=context.now;
  }
  const result={id:h.id,version:h.version,status:h.status};
  next.receipts.push({actor,requestId,fingerprint,result});
  next.receipts=next.receipts.slice(-LIMITS.receipts);
  return {state:next,result,replayed:false};
}
/** Only the viewer-specific projection may be returned to clients. Never return private archive rows or media keys. */
export function visibleStory(story,owner,viewer={}) {
  if(!eligibleStory(story,owner))return false;
  if(viewer.id===owner)return true;
  if(viewer.blocked===true||viewer.profilePrivate!==false&&viewer.follows!==true)return false;
  if(viewer.hiddenStory===true||viewer.storyHiddenIds?.includes(story.id))return false;
  switch(story.audience) {
    case 'public': return true;
    case 'followers': return viewer.follows===true;
    case 'closeFriends': return viewer.closeFriend===true && viewer.follows===true;
    default: return false;
  }
}
export function projectHighlights(state,{ownerId,viewer,stories=[],assets=[],archived=false}) {
  const owner=viewer?.id===ownerId;
  if(archived&&!owner)return [];
  if(!owner&&(viewer?.blocked===true||viewer?.profilePrivate!==false&&viewer?.follows!==true))return [];
  return state.highlights.filter(h=>h.ownerId===ownerId&&h.status===(archived?'archived':'active')).map(h=>{
    const visible=h.storyIds.map(id=>find(stories,id)).filter(s=>visibleStory(s,ownerId,viewer));
    if(!visible.length&&!owner)return null;
    const c=h.cover;
    const cover=c?.kind==='story'&&visible.some(s=>s.id===c.id) ? clone(c) :
      c?.kind==='asset'&&assets.some(a=>a.id===c.id&&a.ownerId===ownerId&&a.kind==='highlight-cover'&&a.status==='ready')&&visible.length ? clone(c) :
      visible.length ? {kind:'story',id:visible[0].id,crop:cropOf()} : null;
    return {id:h.id,ownerId:h.ownerId,title:h.title,version:h.version,status:h.status,updatedAt:h.updatedAt,
      storyIds:visible.map(s=>s.id),cover};
  }).filter(Boolean).sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id));
}
/** Front end reducer helpers: don't allow stale cover selection after removing its story. */
export function toggleStory(draft,id) {
  assertID(id,'story');
  const ids=draft.storyIds.includes(id)?draft.storyIds.filter(x=>x!==id):[...draft.storyIds,id];
  if(ids.length>LIMITS.stories)fail('LIMIT','You can add up to 100 stories.');
  let cover=draft.cover;
  if(!cover||cover.kind==='story'&&!ids.includes(cover.id))cover=ids.length?{kind:'story',id:ids[0],crop:cropOf()}:null;
  return {...draft,storyIds:ids,cover};
}
