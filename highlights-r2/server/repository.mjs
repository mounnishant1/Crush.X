import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID,createHmac,timingSafeEqual} from 'node:crypto';
import {applyCommand,emptyState,eligibleStory,HighlightError,projectHighlights} from '../src/domain.mjs';
import {validateMutation} from '../src/server-contract.mjs';

const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const checkId=x=>{if(!validId(x))throw new HighlightError('INVALID','Invalid identifier.');return x;};
const err=(code,message)=>{throw new HighlightError(code,message);};
const json=JSON.stringify, parse=JSON.parse;
const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>json(k)+':'+stable(v[k])).join(',')+'}':json(v);
const digest=v=>createHash('sha256').update(v).digest('hex');
const id=()=>randomUUID().replace(/-/g,'');
const nowDefault=()=>Date.now();
const imageMimes=new Set(['image/jpeg','image/png','image/webp']);
const storyMimes=new Set([...imageMimes,'video/mp4','video/webm']);
const MAX_STORY=64*1024*1024,MAX_COVER=2*1024*1024;
const schema=`
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS profiles(owner TEXT PRIMARY KEY, private INTEGER NOT NULL CHECK(private IN(0,1)), rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS relations(owner TEXT NOT NULL, viewer TEXT NOT NULL, follows INTEGER NOT NULL, close_friend INTEGER NOT NULL, blocked INTEGER NOT NULL, hide_stories INTEGER NOT NULL, PRIMARY KEY(owner,viewer), FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE TABLE IF NOT EXISTS story_hidden(owner TEXT NOT NULL, viewer TEXT NOT NULL, story TEXT NOT NULL, PRIMARY KEY(owner,viewer,story), FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE TABLE IF NOT EXISTS media(owner TEXT NOT NULL, id TEXT NOT NULL, purpose TEXT NOT NULL CHECK(purpose IN('story','cover','poster')), mime TEXT NOT NULL, content BLOB NOT NULL, created INTEGER NOT NULL, sha TEXT NOT NULL, PRIMARY KEY(owner,id), FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE TABLE IF NOT EXISTS stories(owner TEXT NOT NULL,id TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('active','archived','deleted')),archive_visible INTEGER NOT NULL, audience TEXT NOT NULL CHECK(audience IN('public','followers','closeFriends','private')),title TEXT NOT NULL,created INTEGER NOT NULL,duration INTEGER NOT NULL,media_id TEXT,poster_id TEXT, PRIMARY KEY(owner,id), FOREIGN KEY(owner) REFERENCES profiles(owner), FOREIGN KEY(owner,media_id) REFERENCES media(owner,id), FOREIGN KEY(owner,poster_id) REFERENCES media(owner,id));
CREATE TABLE IF NOT EXISTS highlights(owner TEXT NOT NULL,id TEXT NOT NULL,record TEXT NOT NULL,status TEXT NOT NULL,updated INTEGER NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(owner,id),FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE TABLE IF NOT EXISTS members(owner TEXT NOT NULL,highlight TEXT NOT NULL,story TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(owner,highlight,story),FOREIGN KEY(owner,highlight) REFERENCES highlights(owner,id),FOREIGN KEY(owner,story) REFERENCES stories(owner,id));
CREATE INDEX IF NOT EXISTS by_story ON members(owner,story);
CREATE INDEX IF NOT EXISTS highlights_sort ON highlights(owner,status,updated DESC,id);
CREATE INDEX IF NOT EXISTS stories_sort ON stories(owner,archive_visible,created DESC,id);
CREATE TABLE IF NOT EXISTS cover_refs(owner TEXT NOT NULL,highlight TEXT NOT NULL,asset TEXT NOT NULL, PRIMARY KEY(owner,highlight),FOREIGN KEY(owner,highlight) REFERENCES highlights(owner,id),FOREIGN KEY(owner,asset) REFERENCES media(owner,id));
CREATE INDEX IF NOT EXISTS cover_ref_asset ON cover_refs(owner,asset);
CREATE TABLE IF NOT EXISTS receipts(owner TEXT NOT NULL,request TEXT NOT NULL,operation TEXT NOT NULL,hash TEXT NOT NULL,result TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(owner,request),FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,kind TEXT NOT NULL,record_id TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,FOREIGN KEY(owner) REFERENCES profiles(owner));
CREATE INDEX IF NOT EXISTS events_owner ON events(owner,seq);
PRAGMA user_version=1;`;

export function openRepository(filename,{clock=nowDefault,newId=id,cursorSecret}={}){
 if(!(typeof cursorSecret==='string'||Buffer.isBuffer(cursorSecret))||Buffer.byteLength(cursorSecret)<32)throw Error('Provide >=32 bytes of server-side cursor secret.');
 const db=new DatabaseSync(filename);
 db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
 const version=db.prepare('PRAGMA user_version').get().user_version;
 if(version!==0&&version!==1){db.close();throw Error('Unsupported highlights schema version.');}
 db.exec(schema);
 let inTx=false;
 const sql=(s,...a)=>db.prepare(s).run(...a);
 const one=(s,...a)=>db.prepare(s).get(...a);
 const many=(s,...a)=>db.prepare(s).all(...a);
 function tx(fn,write=true){if(inTx)throw Error('Nested repository transaction.');db.exec(write?'BEGIN IMMEDIATE':'BEGIN');inTx=true;try{const v=fn();if(v&&typeof v.then==='function')throw Error('Async work must happen outside SQLite transactions.');db.exec('COMMIT');return v;}catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{inTx=false;}}
 const profile=owner=>one('SELECT * FROM profiles WHERE owner=?',owner);
 const requireProfile=owner=>profile(checkId(owner))||err('NOT_FOUND','Profile unavailable.');
 const touch=owner=>sql('UPDATE profiles SET rev=rev+1 WHERE owner=?',owner);
 const event=(owner,kind,recordId,version=0)=>sql('INSERT INTO events(owner,kind,record_id,version,created) VALUES(?,?,?,?,?)',owner,kind,recordId,version,clock());
 const storyRow=(owner,s)=>one('SELECT * FROM stories WHERE owner=? AND id=?',owner,s);
 const storyModel=row=>row?{id:row.id,ownerId:row.owner,status:row.status,mediaStatus:row.media_id?'ready':'removed',retained:!!row.media_id,audience:row.audience,archiveVisible:!!row.archive_visible,title:row.title,created:row.created,duration:row.duration,mediaId:row.media_id,posterId:row.poster_id}:null;
 const assetModel=row=>({id:row.id,ownerId:row.owner,status:'ready',kind:'highlight-cover'});
 const hrow=(owner,h)=>one('SELECT * FROM highlights WHERE owner=? AND id=?',owner,h);
 const stateFor=owner=>({highlights:many('SELECT record FROM highlights WHERE owner=? AND status<>?',owner,'deleted').map(r=>parse(r.record)),receipts:[]});
 const mediaMeta=(owner,k)=>one('SELECT id,owner,purpose,mime,created,sha,length(content) AS size FROM media WHERE owner=? AND id=?',owner,k);
 const mediaBytes=(owner,k)=>{const row=one('SELECT mime,content,sha FROM media WHERE owner=? AND id=?',owner,k);if(!row)err('NOT_FOUND','Media unavailable.');return {mime:row.mime,bytes:Buffer.from(row.content),sha:row.sha};};
 function insertMedia(owner,purpose,mime,bytes){
  if(!Buffer.isBuffer(bytes)&&!(bytes instanceof Uint8Array))err('INVALID','Media content required.');
  const b=Buffer.from(bytes);
  if(!b.length||b.length>(purpose==='story'?MAX_STORY:MAX_COVER))err('LIMIT','Media size exceeds permitted limit.');
  if(!(purpose==='story'?storyMimes:imageMimes).has(mime))err('INVALID','Unsupported media format.');
  const key=checkId(newId());sql('INSERT INTO media(owner,id,purpose,mime,content,created,sha) VALUES(?,?,?,?,?,?,?)',owner,key,purpose,mime,b,clock(),digest(b));return key;
 }
 function relation(owner,viewer){
  const p=requireProfile(owner);if(owner===viewer)return {id:viewer,profilePrivate:!!p.private};
  const r=one('SELECT * FROM relations WHERE owner=? AND viewer=?',owner,viewer),inverse=one('SELECT blocked FROM relations WHERE owner=? AND viewer=?',viewer,owner);
  return {id:viewer,profilePrivate:!!p.private,blocked:!!r?.blocked||!!inverse?.blocked,follows:r?.follows===1,closeFriend:r?.close_friend===1,hiddenStory:r?.hide_stories===1,storyHiddenIds:many('SELECT story FROM story_hidden WHERE owner=? AND viewer=?',owner,viewer).map(x=>x.story)};
 }
 function models(owner,highlights){
  const ids=new Set(),coverIds=new Set();for(const h of highlights){for(const s of h.storyIds)ids.add(s);if(h.cover?.kind==='asset')coverIds.add(h.cover.id);}
  return {stories:[...ids].map(s=>storyModel(storyRow(owner,s))).filter(Boolean),assets:[...coverIds].map(k=>mediaMeta(owner,k)).filter(m=>m?.purpose==='cover').map(assetModel)};
 }
 function viewAll(owner,viewer,archived=false){
  requireProfile(viewer);const state=stateFor(owner),m=models(owner,state.highlights);
  return projectHighlights(state,{ownerId:owner,viewer:relation(owner,viewer),stories:m.stories,assets:m.assets,archived});
 }
 function viewOne(owner,viewer,h){const record=viewAll(owner,viewer,false).find(x=>x.id===h);if(record)return record;if(owner===viewer){const archived=viewAll(owner,viewer,true).find(x=>x.id===h);if(archived)return archived;}err('NOT_FOUND','Highlight unavailable.');}
 function receipt(owner,request,op,hash){
  const prev=one('SELECT operation,hash,result FROM receipts WHERE owner=? AND request=?',owner,request);
  if(!prev)return null;if(prev.operation!==op||prev.hash!==hash)err('IDEMPOTENCY','Request identifier already used.');return parse(prev.result);
 }
 function storeReceipt(owner,request,op,hash,result){sql('INSERT INTO receipts(owner,request,operation,hash,result,created) VALUES(?,?,?,?,?,?)',owner,request,op,hash,json(result),clock());}
 function writeHighlight(h){
  sql('INSERT INTO highlights(owner,id,record,status,updated,version) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,id) DO UPDATE SET record=excluded.record,status=excluded.status,updated=excluded.updated,version=excluded.version',h.ownerId,h.id,json(h),h.status,h.updatedAt,h.version);
  sql('DELETE FROM members WHERE owner=? AND highlight=?',h.ownerId,h.id);
  sql('DELETE FROM cover_refs WHERE owner=? AND highlight=?',h.ownerId,h.id);
  if(h.status!=='deleted'){
   for(let i=0;i<h.storyIds.length;i++)sql('INSERT INTO members(owner,highlight,story,position) VALUES(?,?,?,?)',h.ownerId,h.id,h.storyIds[i],i);
   if(h.cover?.kind==='asset')sql('INSERT INTO cover_refs(owner,highlight,asset) VALUES(?,?,?)',h.ownerId,h.id,h.cover.id);
  }
 }
 function cleanupExpiredUnpinned(owner){
  const items=many("SELECT id,media_id,poster_id FROM stories s WHERE owner=? AND status='archived' AND archive_visible=0 AND NOT EXISTS(SELECT 1 FROM members m WHERE m.owner=s.owner AND m.story=s.id)",owner);
  for(const x of items){sql("UPDATE stories SET status='deleted',media_id=NULL,poster_id=NULL WHERE owner=? AND id=?",owner,x.id);if(x.media_id)sql('DELETE FROM media WHERE owner=? AND id=?',owner,x.media_id);if(x.poster_id)sql('DELETE FROM media WHERE owner=? AND id=?',owner,x.poster_id);}
 }
 function currentStamp(owner,viewer){
  const o=requireProfile(owner),v=requireProfile(viewer);return o.rev+':'+v.rev;
 }
 function seal(payload){const b=Buffer.from(json(payload)).toString('base64url');return b+'.'+createHmac('sha256',cursorSecret).update(b).digest('base64url');}
 function unseal(cursor,spec){
  if(typeof cursor!=='string'||cursor.length>2048)err('INVALID','Invalid page cursor.');
  const parts=cursor.split('.');if(parts.length!==2)err('INVALID','Invalid page cursor.');
  const [b,sig]=parts,a=Buffer.from(sig,'base64url'),expected=createHmac('sha256',cursorSecret).update(b).digest();
  if(a.length!==expected.length||!timingSafeEqual(a,expected))err('INVALID','Invalid page cursor.');
  let p;try{p=parse(Buffer.from(b,'base64url').toString('utf8'));}catch{err('INVALID','Invalid page cursor.');}
  for(const k of ['owner','viewer','kind','limit'])if(p[k]!==spec[k])err('INVALID','Page cursor does not match this request.');
  if(p.stamp!==spec.stamp)err('STALE_CURSOR','Highlights changed. Reload the first page.');
  if(!Number.isSafeInteger(p.offset)||p.offset<1||p.offset>100000)err('INVALID','Invalid page cursor.');
  return p.offset;
 }
 function page(reader,{owner,viewer,kind,limit=25,cursor}){
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)err('INVALID','Page limit must be 1–50.');
  const spec={owner,viewer,kind,limit,stamp:currentStamp(owner,viewer)},offset=cursor?unseal(cursor,spec):0;
  const items=reader(offset,limit+1),hasMore=items.length>limit;
  return {items:items.slice(0,limit),cursor:hasMore?seal({...spec,offset:offset+limit}):null};
 }
 function storyProjection(owner,row){
  const s=storyModel(row),m=mediaMeta(owner,s.mediaId),poster=s.posterId?mediaMeta(owner,s.posterId):null;
  return {id:s.id,title:s.title,date:new Date(s.created).toISOString().slice(0,10),created:s.created,duration:s.duration,kind:m?.mime.startsWith('video/')?'video':'image',hasPoster:!!poster};
 }
 return {
  close:()=>db.close(),
  // Trusted app administration / canonical Story service hooks only. Never route to untrusted clients.
  setProfile(owner,{private:priv=true}={}){checkId(owner);return tx(()=>{sql('INSERT INTO profiles(owner,private,rev) VALUES(?,?,0) ON CONFLICT(owner) DO UPDATE SET private=excluded.private,rev=profiles.rev+1',owner,priv?1:0);});},
  setRelation(owner,viewer,{follows=false,closeFriend=false,blocked=false,hideStories=false}={}){return tx(()=>{requireProfile(owner);requireProfile(viewer);sql('INSERT INTO relations VALUES(?,?,?,?,?,?) ON CONFLICT(owner,viewer) DO UPDATE SET follows=excluded.follows,close_friend=excluded.close_friend,blocked=excluded.blocked,hide_stories=excluded.hide_stories',owner,viewer,follows?1:0,closeFriend?1:0,blocked?1:0,hideStories?1:0);touch(owner);if(owner!==viewer)touch(viewer);});},
  hideStory(owner,viewer,story,hide=true){return tx(()=>{requireProfile(owner);requireProfile(viewer);if(!storyRow(owner,checkId(story)))err('NOT_FOUND','Story unavailable.');if(hide)sql('INSERT OR IGNORE INTO story_hidden VALUES(?,?,?)',owner,viewer,story);else sql('DELETE FROM story_hidden WHERE owner=? AND viewer=? AND story=?',owner,viewer,story);touch(owner);if(owner!==viewer)touch(viewer);});},
  ingestStory(owner,{id:storyId,status='active',audience='public',title='Story',created=clock(),duration=5,media,poster=null}){
   checkId(storyId);if(!['active','archived'].includes(status)||!['public','followers','closeFriends','private'].includes(audience)||typeof title!=='string'||title.length>320||!Number.isSafeInteger(created)||created<0||created>8.64e15||!Number.isInteger(duration)||duration<1||duration>60||!media)err('INVALID','Invalid trusted story metadata.');
   return tx(()=>{requireProfile(owner);if(storyRow(owner,storyId))err('CONFLICT','Story already exists.');const key=insertMedia(owner,'story',media.mime,media.bytes),posterId=poster?insertMedia(owner,'poster',poster.mime,poster.bytes):null;
    if(media.mime.startsWith('video/')&&!posterId)err('INVALID','Video requires a verified poster.');
    sql('INSERT INTO stories VALUES(?,?,?,?,?,?,?,?,?,?)',owner,storyId,status,1,audience,title,created,duration,key,posterId);touch(owner);event(owner,'story-ingested',storyId);return storyId;
   });
  },
  expireStory(owner,storyId,{archiveEnabled}){return tx(()=>{requireProfile(owner);const row=storyRow(owner,checkId(storyId));if(!row||row.status==='deleted')err('NOT_FOUND','Story unavailable.');if(row.status!=='active')return;sql("UPDATE stories SET status='archived',archive_visible=? WHERE owner=? AND id=?",archiveEnabled===true?1:0,owner,storyId);cleanupExpiredUnpinned(owner);touch(owner);event(owner,'story-expired',storyId);});},
  setStoryAudience(owner,storyId,audience){if(!['public','followers','closeFriends','private'].includes(audience))err('INVALID','Invalid audience.');return tx(()=>{requireProfile(owner);const row=storyRow(owner,checkId(storyId));if(!row||row.status==='deleted')err('NOT_FOUND','Story unavailable.');sql('UPDATE stories SET audience=? WHERE owner=? AND id=?',audience,owner,storyId);touch(owner);event(owner,'story-audience',storyId);});},
  revokeStory(owner,storyId){return tx(()=>{requireProfile(owner);const row=storyRow(owner,checkId(storyId));if(!row||row.status==='deleted')return false;
   const refs=many('SELECT h.record FROM highlights h JOIN members m ON h.owner=m.owner AND h.id=m.highlight WHERE m.owner=? AND m.story=?',owner,storyId);
   for(const r of refs){const h=parse(r.record);h.storyIds=h.storyIds.filter(x=>x!==storyId);if(h.cover?.kind==='story'&&h.cover.id===storyId)h.cover=h.storyIds.length?{kind:'story',id:h.storyIds[0],crop:{x:.5,y:.5,zoom:1}}:null;if(!h.storyIds.length)h.cover=null;h.version++;h.updatedAt=clock();writeHighlight(h);event(owner,'highlight-updated',h.id,h.version);}
   sql("UPDATE stories SET status='deleted',archive_visible=0,media_id=NULL,poster_id=NULL WHERE owner=? AND id=?",owner,storyId);if(row.media_id)sql('DELETE FROM media WHERE owner=? AND id=?',owner,row.media_id);if(row.poster_id)sql('DELETE FROM media WHERE owner=? AND id=?',owner,row.poster_id);touch(owner);event(owner,'story-revoked',storyId);return true;
  });},
  // Normalized, metadata-stripped cover bytes must come from the trusted decoder.
  uploadCover(owner,{requestId,originalDigest,bytes}){
   checkId(requestId);if(typeof originalDigest!=='string'||!(/^[0-9a-f]{64}$/).test(originalDigest))err('INVALID','Missing cover digest.');
   if(!Buffer.isBuffer(bytes)||bytes.length<4||bytes.length>MAX_COVER||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)err('INVALID','Normalized JPEG required.');
   return tx(()=>{requireProfile(owner);const old=receipt(owner,requestId,'cover',originalDigest);if(old){if(!mediaMeta(owner,old.id))err('GONE','The unused cover expired. Choose it again.');return old;}
    const count=one("SELECT count(*) AS n FROM media WHERE owner=? AND purpose='cover'",owner).n;if(count>=300)err('LIMIT','Cover quota reached. Remove unused covers or retry later.');
    const key=insertMedia(owner,'cover','image/jpeg',bytes),result={id:key};storeReceipt(owner,requestId,'cover',originalDigest,result);touch(owner);return result;
   });
  },
  mutate(owner,input){const command=validateMutation(input),hash=digest(stable(command));return tx(()=>{requireProfile(owner);const old=receipt(owner,command.requestId,'mutation',hash);if(old)return old;
    const state=stateFor(owner),existing=command.id?hrow(owner,command.id):null;if(command.type!=='create'&&!existing)err('NOT_FOUND','Highlight unavailable.');
    const current=existing?parse(existing.record):null;
    const selected=command.storyIds||current?.storyIds||[],cover=command.cover||current?.cover;
    const stories=selected.map(s=>storyModel(storyRow(owner,s))).filter(Boolean);
    // Expired non-archive stories may remain pinned only within that existing collection.
    if(['create','update'].includes(command.type))for(const s of stories)if(!s.archiveVisible&&s.status!=='active'&&!current?.storyIds.includes(s.id))err('STORY_UNAVAILABLE','Story is no longer selectable.');
    const assets=cover?.kind==='asset'?[mediaMeta(owner,cover.id)].filter(m=>m?.purpose==='cover').map(assetModel):[];
    const generatedId=checkId(newId());if(command.type==='create'&&hrow(owner,generatedId))err('CONFLICT','Generated highlight identifier already used.');
    const result=applyCommand(state,{actorId:owner,now:clock(),newId:generatedId,stories,assets},command);
    const record=result.state.highlights.find(h=>h.id===result.result.id);
    if(!record)throw Error('Mutation record missing.');
    writeHighlight(record);cleanupExpiredUnpinned(owner);storeReceipt(owner,command.requestId,'mutation',hash,result.result);touch(owner);event(owner,'highlight-'+record.status,record.id,record.version);return result.result;
   });},
  receipt(owner,requestId){return tx(()=>{requireProfile(owner);const r=one('SELECT operation,result FROM receipts WHERE owner=? AND request=?',owner,checkId(requestId));return r?{operation:r.operation,result:parse(r.result)}:null;},false);},
  list(owner,viewer,{archived=false,limit=25,cursor}={}){return tx(()=>{requireProfile(owner);requireProfile(viewer);if(archived&&owner!==viewer)err('NOT_FOUND','Archive unavailable.');return page((offset,n)=>viewAll(owner,viewer,archived).slice(offset,offset+n).map(h=>({...h,stories:h.storyIds.map(s=>storyProjection(owner,storyRow(owner,s)))})),{owner,viewer,kind:archived?'archived':'active',limit,cursor});},false);},
  detail(owner,viewer,h){return tx(()=>{const projected=viewOne(owner,viewer,checkId(h));const stories=projected.storyIds.map(s=>storyProjection(owner,storyRow(owner,s)));return {...projected,stories};},false);},
  archiveStories(owner,{limit=25,cursor}={}){return tx(()=>{requireProfile(owner);return page((offset,n)=>many("SELECT * FROM stories WHERE owner=? AND status IN('active','archived') AND archive_visible=1 AND media_id IS NOT NULL ORDER BY created DESC,id LIMIT ? OFFSET ?",owner,n,offset).map(s=>storyProjection(owner,s)),{owner,viewer:owner,kind:'stories',limit,cursor});},false);},
  mediaForHighlight(owner,viewer,h,part,storyId){return tx(()=>{const projected=viewOne(owner,viewer,checkId(h));
   if(part==='cover'){const c=projected.cover;if(!c)err('NOT_FOUND','Cover unavailable.');if(c.kind==='asset')return mediaBytes(owner,c.id);const s=storyRow(owner,c.id);return mediaBytes(owner,s.poster_id||s.media_id);}
   if(!['story','poster'].includes(part)||!projected.storyIds.includes(checkId(storyId)))err('NOT_FOUND','Media unavailable.');
   const s=storyRow(owner,storyId);return mediaBytes(owner,part==='poster'?s.poster_id||s.media_id:s.media_id);
  },false);},
  archiveMedia(owner,storyId,poster=false){return tx(()=>{requireProfile(owner);const s=storyRow(owner,checkId(storyId));if(!s||!s.archive_visible||!s.media_id)err('NOT_FOUND','Archive media unavailable.');return mediaBytes(owner,poster?s.poster_id||s.media_id:s.media_id);},false);},
  ownerCover(owner,asset){return tx(()=>{requireProfile(owner);const a=mediaMeta(owner,checkId(asset));if(a?.purpose!=='cover')err('NOT_FOUND','Cover unavailable.');return mediaBytes(owner,a.id);},false);},
  events(owner,{after=0,limit=100}={}){if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)err('INVALID','Invalid event cursor.');return tx(()=>{requireProfile(owner);const items=many('SELECT seq,kind,record_id AS id,version,created FROM events WHERE owner=? AND seq>? ORDER BY seq LIMIT ?',owner,after,limit);return {items,next:items.at(-1)?.seq||after};},false);},
  // Run as trusted scheduled maintenance; grace protects incomplete drafts.
  gcCovers(owner,{graceMs=7*86400000}={}){if(!Number.isSafeInteger(graceMs)||graceMs<3600000)err('INVALID','Cover grace period too short.');return tx(()=>{requireProfile(owner);const r=sql("DELETE FROM media AS a WHERE owner=? AND purpose='cover' AND created<? AND NOT EXISTS(SELECT 1 FROM cover_refs c WHERE c.owner=a.owner AND c.asset=a.id)",owner,clock()-graceMs);if(r.changes)touch(owner);return Number(r.changes);});},
  stats(owner){return tx(()=>({highlights:one("SELECT count(*) n FROM highlights WHERE owner=? AND status<>'deleted'",owner).n,media:one('SELECT count(*) n FROM media WHERE owner=?',owner).n,receipts:one('SELECT count(*) n FROM receipts WHERE owner=?',owner).n}),false);}
 };
}
