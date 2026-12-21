import {HighlightError} from './domain.mjs';
import {createMutationCoordinator} from './mutation-journal.mjs';
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const err=(code,message)=>{throw new HighlightError(code,message);};
const uuid=()=>crypto.randomUUID().replace(/-/g,'');
/** Same-origin host session adapter. Cookie/session auth must also authorize image/video GETs.
 * For bearer-only hosts use their authorized media-ticket gateway instead of storing tokens in URLs.
 */
export function createHttpHighlightsService({actorId,ownerId,baseURL,deepLink,journal,csrfHeaders,fetchImpl=fetch,isCurrent=()=>true,mediaURL,copyLink,shareExternal,sendTo}){
 if(!validId(actorId)||!validId(ownerId)||typeof csrfHeaders!=='function'||typeof deepLink!=='function'||typeof copyLink!=='function'||typeof shareExternal!=='function')throw Error('Authenticated profile context and host share/CSRF ports required.');
 const origin=new URL(baseURL);if(origin.username||origin.password||origin.search||origin.hash||!['https:','http:'].includes(origin.protocol)||origin.protocol==='http:'&&!['127.0.0.1','localhost'].includes(origin.hostname))throw Error('HTTPS service URL required (loopback allowed for tests).');
 const base=origin.href.replace(/\/$/,'')+'/v1/highlights',isOwner=actorId===ownerId,controller=new AbortController(),coverCache=new Map(),uploadKeys=new Map();
 let destroyed=false;
 const live=()=>{if(destroyed||!isCurrent())err('STALE_SESSION','Account changed. Reopen Highlights.');};
 const url=path=>base+path;
 const media=path=>{const raw=mediaURL?mediaURL(url(path)):url(path);if(typeof raw!=='string')err('INVALID','Invalid authorized media URL.');const u=new URL(raw,origin);if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','localhost'].includes(u.hostname)))err('INVALID','Invalid media URL.');return u.href;};
 const ownerPath='/profiles/'+encodeURIComponent(ownerId)+'/collections';
 async function call(path,{method='GET',body,headers={},missing=false}={}){
  live();let res;const auth=await csrfHeaders(method);live();
  try{res=await fetchImpl(url(path),{method,body,headers:{...auth,...headers},credentials:'same-origin',redirect:'error',cache:'no-store',signal:controller.signal});}
  catch{live();err('UNKNOWN_OUTCOME','Network unavailable. Retry safely.');}
  live();if(missing&&res.status===404)return null;let value;try{value=await res.json();}catch{err('UNKNOWN_OUTCOME','Server response unavailable. Retry safely.');}if(!res.ok){const allowed=/^[A-Z_]{2,60}$/.test(value?.code||'')?value.code:'UNKNOWN_OUTCOME';err(allowed,typeof value?.message==='string'?value.message.slice(0,240):'Request failed.');}return value;
 }
 const coord=isOwner?createMutationCoordinator({actorId,journal,submit:command=>call('/me/mutations',{method:'POST',body:JSON.stringify(command),headers:{'Content-Type':'application/json'}}),lookupReceipt:id=>call('/me/receipts/'+id,{missing:true}),isCurrent:()=>!destroyed&&isCurrent()}):null;
 function pathFor(id){if(!validId(id))err('INVALID','Invalid collection ID.');return ownerPath+'/'+id;}
 function storyFrom(s,p){return {...s,src:media(p+'/media'),poster:s.hasPoster?media(p+'/poster'):undefined};}
 async function collections(archived=false){
  const result=[];let cursor,seen=new Set();do{
   const page=await call(ownerPath+'?limit=10'+(archived?'&archived=true':'')+(cursor?'&cursor='+encodeURIComponent(cursor):''));
   if(!Array.isArray(page.items)||result.length+page.items.length>100)err('INVALID','Invalid collection response.');
   result.push(...page.items);cursor=page.cursor;if(cursor){if(seen.has(cursor))err('INVALID','Repeated page cursor.');seen.add(cursor);}
  }while(cursor);return result;
 }
 const archivePage=async cursor=>{const p=await call('/me/archive?limit=30'+(cursor?'&cursor='+encodeURIComponent(cursor):''));return {stories:p.items.map(s=>storyFrom(s,'/me/archive/'+s.id)),cursor:p.cursor};};
 const ownerOnly=()=>{if(!isOwner)err('FORBIDDEN','Owner action only.');live();};
 return {
  ownerId,isOwner,isDemo:false,
  async snapshot(){
   const active=await collections(),archived=isOwner?await collections(true):[],first=isOwner?await archivePage():{stories:[],cursor:null};
   const stories=new Map(first.stories.map(s=>[s.id,s])),assets=new Map(coverCache);
   for(const h of [...active,...archived]){
    for(const s of h.stories||[])if(!stories.has(s.id))stories.set(s.id,storyFrom(s,pathFor(h.id)+'/stories/'+s.id));
    if(h.cover?.kind==='asset')assets.set(h.cover.id,{id:h.cover.id,src:media(pathFor(h.id)+'/cover')});
   }
   live();return {highlights:active,archived,stories:[...stories.values()],assets:[...assets.values()],archiveStoryIds:first.stories.map(s=>s.id),archiveCursor:first.cursor};
  },
  loadMoreArchive(cursor){ownerOnly();return archivePage(cursor);},
  mutate(command){ownerOnly();return coord.mutate(command);},
  pendingAction(){return coord?coord.pending():Promise.resolve(null);},
  recoverPending(){ownerOnly();return coord.recover();},
  acknowledgePending(result){ownerOnly();return coord.acknowledge(result);},
  async uploadCover(file){
   ownerOnly();if(!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>12*1024*1024)err('LIMIT','Choose an image up to 12 MB.');
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');
   let key=uploadKeys.get(hash);if(!key){key=uuid();uploadKeys.set(hash,key);}
   let a;try{a=await call('/me/covers',{method:'POST',body:file,headers:{'Content-Type':file.type||'application/octet-stream','Idempotency-Key':key}});}catch(e){if(e.code==='GONE')uploadKeys.delete(hash);throw e;}
   const asset={id:a.id,src:media('/me/covers/'+a.id+'/media')};coverCache.set(a.id,asset);return asset;
  },
  link(h){const result=deepLink(ownerId,h),u=new URL(result);if(u.protocol!=='https:'||u.username||u.password)err('INVALID','Canonical HTTPS link required.');return u.href;},
  copyLink,shareExternal,...(sendTo?{sendTo}:{}),
  async syncEvents(after=0){ownerOnly();return call('/me/events?after='+encodeURIComponent(after));},
  destroy(){destroyed=true;controller.abort();coord?.destroy();coverCache.clear();uploadKeys.clear();}
 };
}
