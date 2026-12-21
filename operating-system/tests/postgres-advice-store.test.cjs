'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPostgresAdviceStore}=require('../durable/postgres-advice-store.cjs');
const VALID='00000000-0000-4000-8000-000000000001';
const MALFORMED='-'.repeat(36);
function row(id){return {id,subject:'alice',workflow:'reels',input_hash:'a'.repeat(64),status:'queued',attempts:0,
 created_at_ms:1,next_run_at_ms:1,due_at_ms:1,expires_at_ms:2000,
 sealed:{iv:'a',tag:'b',data:'c'},sealed_result:null,lease_token:null,lease_until_ms:null,finished_at_ms:null,code:null};}
function pool(rowValue=null){
 return {queries:[],async query(text,values){
  this.queries.push({text,values});
  if(text.startsWith('INSERT'))return {rows:[{id:values[0]}]};
  return {rows:rowValue?[rowValue]:[]};
 }};
}
function job(id){return {id,subject:'alice',workflow:'reels',inputHash:'a'.repeat(64),status:'queued',attempts:0,
 createdAt:1,nextRunAt:1,expiresAt:2000,sealed:{iv:'a',tag:'b',data:'c'}};}
test('postgres advice store rejects malformed IDs before querying',async()=>{
 const db=pool(row(MALFORMED)),store=createPostgresAdviceStore({pool:db});
 assert.equal(await store.get(MALFORMED),null);
 assert.equal(db.queries.length,0);
 await assert.rejects(store.insert(job(MALFORMED)),/POSTGRES_ADVICE_JOB_INVALID/);
 assert.equal(db.queries.length,0);
 await assert.rejects(store.settle({id:MALFORMED,leaseToken:'lease',status:'failed',now:1}),/POSTGRES_ADVICE_SETTLE_INVALID/);
 await assert.rejects(store.cancel({id:MALFORMED,subject:'alice',now:1}),/POSTGRES_ADVICE_CANCEL_INVALID/);
 await assert.rejects(store.purge({id:MALFORMED,subject:'alice'}),/POSTGRES_ADVICE_PURGE_INVALID/);
 assert.equal(db.queries.length,0);
});
test('postgres advice store retains a valid UUID control',async()=>{
 const db=pool(row(VALID)),store=createPostgresAdviceStore({pool:db});
 assert.equal((await store.get(VALID))?.id,VALID);
 assert.equal(await store.insert(job(VALID)),true);
 assert.equal(db.queries.length,2);
});
