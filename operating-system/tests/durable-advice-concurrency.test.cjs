'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createDurableAdvisoryQueue}=require('../durable/advice-queue.cjs');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function waitFor(predicate){
 for(let i=0;i<1000;i++){if(predicate())return;await turn();}
 throw Error('timed out waiting for race orchestration');
}
function harness(){
 const rows=new Map(),clone=value=>value?structuredClone(value):null;
 let gets=0,accepted=0,releaseGet,releaseAudit;
 const getGate=new Promise(resolve=>{releaseGet=resolve;});
 const auditGate=new Promise(resolve=>{releaseAudit=resolve;});
 const store={
  async get(id){const snapshot=clone(rows.get(id));gets++;await getGate;return snapshot;},
  async insert(job){if(rows.has(job.id))return false;rows.set(job.id,clone(job));return true;},
  async claim(){return null;},async settle(){return false;},async cancel(){return false;},async purge(){return false;}
 };
 const queue=createDurableAdvisoryQueue({
  store,
  permissions:{issue:async({credential})=>({subject:credential}),check:async grant=>grant},
  audit:{record:async event=>{if(event.event==='advice.accepted'){accepted++;await auditGate;}return true;}},
  consents:{check:async()=>true},modelProvider:{suggest:async()=> 'advice'},
  getRoles:async()=>['user'],isAccountActive:async()=>true,now:()=>1900000000000,
  hmacKey:randomBytes(32),encryptionKey:randomBytes(32)
 });
 const base={credential:'alice',subject:'alice',workflow:'reels',prompt:'Help with caption hooks',context:'short clip',requestId:'request-0001'};
 async function submitPair(second){
  const firstPromise=queue.submit(base),secondPromise=queue.submit(second);
  const allOutcomes=Promise.allSettled([firstPromise,secondPromise]);
  try{
   await waitFor(()=>gets>=1);
   for(let i=0;i<5;i++)await turn();
   releaseGet();
   await waitFor(()=>accepted>=1);
   for(let i=0;i<5;i++)await turn();
   releaseAudit();
   const outcomes=await allOutcomes;
   return {outcomes,gets,accepted,jobs:rows.size};
  }finally{releaseGet();releaseAudit();}
 }
 return {base,submitPair};
}
test('concurrent identical advice submissions share one acceptance audit and job',async()=>{
 const h=harness(),result=await h.submitPair(h.base);
 assert.equal(result.accepted,1,'duplicate acceptance audits');
 assert.equal(result.jobs,1);
 assert.equal(result.outcomes.every(outcome=>outcome.status==='fulfilled'),true);
 assert.equal(result.outcomes[0].value.jobId,result.outcomes[1].value.jobId);
});
test('concurrent changed payload conflicts before a second acceptance audit',async()=>{
 const h=harness(),result=await h.submitPair({...h.base,prompt:'changed payload'});
 assert.equal(result.accepted,1,'conflicting request was audited as accepted');
 assert.equal(result.jobs,1);
 assert.equal(result.outcomes.filter(outcome=>outcome.status==='fulfilled').length,1);
 const rejected=result.outcomes.find(outcome=>outcome.status==='rejected');
 assert.match(rejected?.reason?.message||'',/IDEMPOTENCY_CONFLICT/);
});
