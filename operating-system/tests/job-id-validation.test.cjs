'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {createAuraHttpHandler}=require('../http/aura-handler.cjs');
const {createAIHttpHandler}=require('../http/ai-handler.cjs');
const {createContentHttpHandler}=require('../http/content-handler.cjs');
const NOW=2000000000000,TOKEN='a'.repeat(40);
const VALID='00000000-0000-4000-8000-000000000001';
const MALFORMED='00000000-'+'-'.repeat(27);
const identity=async()=>({verified:true,subject:'alice',expiresAt:NOW+60000});
const headers={authorization:'Bearer '+TOKEN,origin:'https://crushx.in'};
assert.equal(MALFORMED.length,36);
async function withServer(handler,fn){
 const server=createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{return await fn('http://127.0.0.1:'+server.address().port);}
 finally{await new Promise(resolve=>server.close(resolve));}
}
function taskSystem(calls){
 return {aura:{invoke:async()=>{throw Error('UNEXPECTED_INVOKE');}},tasks:{
  inspect:async({jobId})=>{calls.push(['inspect',jobId]);return {jobId,status:'queued'};},
  cancel:async({jobId})=>{calls.push(['cancel',jobId]);return {jobId,status:'cancelled'};}
 }};
}
async function auraStatuses(Handler,calls){
 const handler=Handler({system:taskSystem(calls),verifyCredential:identity,
  allowedOrigins:['https://crushx.in'],now:()=>NOW});
 return withServer(handler,async url=>{
  const malformed=[];
  for(const [method,suffix] of [['GET',''],['POST','/cancel']]){
   const response=await fetch(url+'/v1/aura/jobs/'+MALFORMED+suffix,{method,headers});
   malformed.push(response.status);await response.arrayBuffer();
  }
  const valid=[];
  for(const [method,suffix] of [['GET',''],['POST','/cancel']]){
   const response=await fetch(url+'/v1/aura/jobs/'+VALID+suffix,{method,headers});
   valid.push(response.status);await response.arrayBuffer();
  }
  return {malformed,valid};
 });
}
for(const [name,Handler] of [['AURA',createAuraHttpHandler],['AI',createAIHttpHandler]])
 test(name+' HTTP validates job IDs before task access and retains valid controls',async()=>{
  const calls=[],result=await auraStatuses(Handler,calls);
  assert.deepEqual(result.malformed,[404,404]);
  assert.deepEqual(result.valid,[200,200]);
  assert.deepEqual(calls,[['inspect',VALID],['cancel',VALID]]);
 });
test('content HTTP validates job IDs before task access and retains a valid control',async()=>{
 const calls=[],system={...taskSystem(calls),audit:{record:async()=>true}};
 const contentStore={
  getPreferences:async()=>({}),setPreferences:async value=>value,eraseHistory:async()=>({erased:true}),
  checkConsent:async()=>false,loadAuthorizedContent:async()=>[],authorizeContent:async()=>false
 };
 const handler=createContentHttpHandler({system,verifyCredential:identity,
  checkActiveAccount:async()=>true,contentStore,allowedOrigins:['https://crushx.in'],
  consumeRateLimit:async()=>true,now:()=>NOW});
 const result=await withServer(handler,async url=>{
  const malformed=await fetch(url+'/v1/content/jobs/'+MALFORMED,{headers});
  const malformedStatus=malformed.status;await malformed.arrayBuffer();
  const valid=await fetch(url+'/v1/content/jobs/'+VALID,{headers});
  const validStatus=valid.status;await valid.arrayBuffer();
  return {malformedStatus,validStatus};
 });
 assert.equal(result.malformedStatus,404);
 assert.equal(result.validStatus,200);
 assert.deepEqual(calls,[['inspect',VALID]]);
});
