import {HighlightError} from './domain.mjs';
const stable=v=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const identity=c=>stable(Object.fromEntries(Object.entries(c).filter(([k])=>k!=='requestId')));
const fail=(code,message)=>{throw new HighlightError(code,message);};
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const terminal=new Set(['INVALID','TITLE','CROP','COVER','SELECTION','CONFLICT','STORY_UNAVAILABLE','IDEMPOTENCY','LIMIT','NOT_FOUND','GONE']);
/**
 * Persist before network writes; unknown result can only be reconciled with the same request.
 * Journal port must provide durable atomic get/set/remove scoped to an authenticated owner.
 * Real app should use its encrypted per-account outbox; never store auth tokens in journals.
 */
export function createMutationCoordinator({actorId,journal,submit,lookupReceipt,isCurrent=()=>true}){
 if(!validId(actorId)||!journal||typeof submit!=='function'||typeof lookupReceipt!=='function')throw Error('Authenticated actor and durable journal/transport required.');
 let busy=false,destroyed=false;
 const key='highlights-r2:'+actorId;
 function live(){if(destroyed||!isCurrent())fail('STALE_SESSION','Account changed. Reopen Highlights.');}
 async function read(){const r=await journal.get(key);if(r==null)return null;if(r.actor!==actorId||r.schema!==1||!validId(r.command?.requestId)||!['pending','committed'].includes(r.phase))fail('JOURNAL','Pending action is damaged. Contact support before creating another.');return r;}
 async function write(record){await journal.set(key,structuredClone(record));}
 async function exclusive(fn){live();if(busy)fail('BUSY','A highlight request is already running.');busy=true;try{return await fn();}finally{busy=false;}}
 async function run(record){
  live();let result;
  try{result=await submit(record.command);}
  catch(e){if(!destroyed&&isCurrent()&&terminal.has(e?.code))await journal.remove(key);throw e;}
  // Persist a successful response even if the old screen/session was destroyed; never mutate another owner's key.
  if(!result||!validId(result.id)||!Number.isSafeInteger(result.version)||!['active','archived','deleted'].includes(result.status))fail('UNKNOWN_OUTCOME','Response was incomplete. Recover the pending request.');
  await write({...record,phase:'committed',result});live();return result;
 }
 return {
  mutate:command=>exclusive(async()=>{
   if(!validId(command?.requestId))fail('INVALID','Request identifier required.');
   const previous=await read();live();
   if(previous){if(identity(previous.command)!==identity(command))fail('PENDING_ACTION','Resolve your previous save before starting a different action.');if(previous.phase==='committed')return previous.result;return run(previous);}
   const r={schema:1,actor:actorId,phase:'pending',command:structuredClone(command)};await write(r);return run(r);
  }),
  pending:async()=>{live();const p=await read();live();return p?{phase:p.phase,type:p.command.type,requestId:p.command.requestId}:null;},
  recover:()=>exclusive(async()=>{
   const r=await read();live();if(!r)return null;if(r.phase==='committed')return r.result;
   const found=await lookupReceipt(r.command.requestId);live();
   if(found){if(found.operation!=='mutation'||!validId(found.result?.id)||!Number.isSafeInteger(found.result?.version))fail('UNKNOWN_OUTCOME','Unexpected receipt. Contact support.');await write({...r,phase:'committed',result:found.result});return found.result;}
   return run(r);
  }),
  acknowledge:result=>exclusive(async()=>{const r=await read();live();if(!r)return;if(r.phase!=='committed'||!result||result.id!==r.result.id||result.version!==r.result.version||result.status!==r.result.status)fail('PENDING_ACTION','Pending action is not acknowledged.');await journal.remove(key);}),
  destroy(){destroyed=true;}
 };
}
/** Local reference only: per-tab sessionStorage survives reload, not guaranteed process death. */
export function makeSessionJournal(storage){if(!storage)throw Error('Storage required.');return {async get(k){const s=storage.getItem(k);return s?JSON.parse(s):null;},async set(k,v){storage.setItem(k,JSON.stringify(v));},async remove(k){storage.removeItem(k);}};}
