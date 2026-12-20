import {applyCommand,HighlightError,projectHighlights} from './domain.mjs';
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
function reject(code,message){throw new HighlightError(code,message);}
const fields=new Set(['type','id','expectedVersion','requestId','title','storyIds','cover']);
/** Whitelist and bound transport data before entering the reducer. */
export function validateMutation(body){
 if(!body||typeof body!=='object'||Array.isArray(body))reject('INVALID','Invalid request.');
 if(Object.keys(body).some(k=>!fields.has(k)))reject('INVALID','Unexpected request field.');
 if(!['create','update','archive','restore','delete'].includes(body.type)||!validId(body.requestId))reject('INVALID','Invalid operation.');
 const permitted=(body.type==='create'?['type','requestId','title','storyIds','cover']:body.type==='update'?['type','requestId','id','expectedVersion','title','storyIds','cover']:['type','requestId','id','expectedVersion']);
 if(Object.keys(body).some(k=>!permitted.includes(k)))reject('INVALID','Unexpected operation field.');
 if(body.type!=='create'&&(!validId(body.id)||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1))reject('INVALID','Invalid revision.');
 if(['create','update'].includes(body.type)){
  if(typeof body.title!=='string'||body.title.length>320||!Array.isArray(body.storyIds)||body.storyIds.length>100||body.storyIds.some(v=>!validId(v)))reject('INVALID','Invalid title or stories.');
  if(body.cover!==null&&body.cover!==undefined){
   const c=body.cover;
   if(typeof c!=='object'||Object.keys(c).some(k=>!['kind','id','crop'].includes(k))||!['story','asset'].includes(c.kind)||!validId(c.id)||!c.crop||Object.keys(c.crop).some(k=>!['x','y','zoom'].includes(k)))reject('INVALID','Invalid cover.');
  }
 }
 return structuredClone(body);
}
/**
 * Host owns repository implementation and authentication. The transaction must
 * cover canonical records, revision checks, idempotency receipts and retention reservations.
 * Do not expose this function through a public route without real auth/rate limits.
 */
export function createHighlightHandlers({repo,clock=Date.now,newId}){
 if(!repo||typeof newId!=='function')throw Error('Repository and ID generator required.');
 return {
  async mutate(auth,body){
   if(!auth?.verified||!validId(auth.subject))reject('UNAUTHENTICATED','Sign in required.');
   const command=validateMutation(body),actorId=auth.subject;
   return repo.withOwnerTransaction(actorId,async tx=>{
    const context=await tx.readOwnerContext();
    const result=applyCommand(context.state,{actorId,stories:context.stories,assets:context.assets,now:clock(),newId:newId()},command);
    if(!result.replayed)await tx.commitHighlights(result.state,{command,result:result.result});
    return result.result;
   });
  },
  async list(auth,ownerId,{archived=false}={}){
   if(!auth?.verified||!validId(auth.subject))reject('UNAUTHENTICATED','Sign in required.');
   if(!validId(ownerId))reject('INVALID','Invalid owner.');
   if(archived&&auth.subject!==ownerId)reject('NOT_FOUND','Archive unavailable.');
   // readViewContext MUST derive relationship and block flags from authoritative records.
   const context=await repo.readViewContext(ownerId,auth.subject);
   return projectHighlights(context.state,{ownerId,viewer:{...context.viewer,id:auth.subject},stories:context.stories,assets:context.assets,archived});
  }
 };
}
