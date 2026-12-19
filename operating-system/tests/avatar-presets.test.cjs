'use strict';
// Avatar preset persistence: account-scoped, validated, never biometric.
const test=require('node:test');
const assert=require('node:assert/strict');
const {createOperatingSystem}=require('../index.cjs');
const {avatarPresetArgs}=require('../features/user-features.cjs');

function make(adapter){
 let time=1000,saves=[];
 const os=createOperatingSystem({
  now:()=>time,ownerSubject:'owner-sub',
  verifyCredential:async token=>token==='alice'?{verified:true,subject:'alice',expiresAt:time+100000}:{verified:false,subject:'alice',expiresAt:time+100000},
  getRoles:async()=>['user'],
  auditSink:async()=>true,
  userFeatures:{saveAvatarPreset:async context=>{saves.push(context);return {saved:true,presetId:'preset-'+saves.length};},...adapter}
 });
 return {os,saves,tick:n=>time+=n};
}
async function dispatch(os,credential,toolName,args,resourceOwner,idempotencyKey){
 const receipt=await os.aura.invoke({credential,toolName,args,resourceOwner,idempotencyKey});
 const result=await os.tasks.runNext();
 assert.equal(result.jobId,receipt.jobId);
 return os.tasks.inspect({credential,jobId:receipt.jobId});
}
const validDefinition=JSON.stringify({kind:'crushx-avatar',version:1,avatar:{name:'Server Side'}});

test('avatar preset args validate shape and reject biometric-sized or malformed payloads',()=>{
 assert.equal(avatarPresetArgs({presetName:'Hero',definition:validDefinition}),true);
 // Wrong keys, oversized definition, empty/oversized names, non-strings.
 assert.equal(avatarPresetArgs({presetName:'Hero'}),false);
 assert.equal(avatarPresetArgs({presetName:'Hero',definition:validDefinition,faceSample:'AAAA'}),false);
 assert.equal(avatarPresetArgs({presetName:'Hero',definition:'x'.repeat(4097)}),false);
 assert.equal(avatarPresetArgs({presetName:'',definition:validDefinition}),false);
 assert.equal(avatarPresetArgs({presetName:'x'.repeat(41),definition:validDefinition}),false);
 assert.equal(avatarPresetArgs({presetName:'Hero',definition:123}),false);
 assert.equal(avatarPresetArgs(null),false);
});

test('saving an avatar preset is account-scoped and never applied automatically',async()=>{
 const x=make();await x.os.start();
 const r=await dispatch(x.os,'alice','avatar.save-preset',
  {presetName:'  My Hero  ',definition:validDefinition},'alice','avatar-preset-0001');
 assert.equal(r.status,'completed');
 assert.deepEqual(r.result,{saved:true,presetId:'preset-1',applied:false,presetName:'My Hero'});
 assert.equal(x.saves.length,1);
 assert.equal(x.saves[0].subject,'alice');
 assert.equal(x.saves[0].resourceOwner,'alice');
 assert.equal(x.saves[0].request.presetName,'  My Hero  ');
});

test('cross-account and unauthenticated preset saves fail closed',async()=>{
 const x=make();await x.os.start();
 await assert.rejects(x.os.aura.invoke({credential:'alice',toolName:'avatar.save-preset',
  args:{presetName:'Stolen',definition:validDefinition},resourceOwner:'bob',idempotencyKey:'avatar-deny-0001'}),/ACCESS_DENIED/);
 await assert.rejects(x.os.aura.invoke({credential:'invalid',toolName:'avatar.save-preset',
  args:{presetName:'Stolen',definition:validDefinition},resourceOwner:'alice',idempotencyKey:'avatar-deny-0002'}),/ACCESS_DENIED/);
 assert.equal(x.saves.length,0);
});

test('invalid preset arguments never reach the persistence adapter',async()=>{
 const x=make();await x.os.start();
 // Oversized payloads are rejected by safeJson (INVALID_PAYLOAD) before
 // validation; malformed shapes are rejected by validateArgs. Both fail closed.
 for(const [args,key,rejection] of [
  [{presetName:'Big',definition:'x'.repeat(7000)},'avatar-bad-0001',/INVALID_PAYLOAD/],
  [{presetName:'',definition:validDefinition},'avatar-bad-0002',/INVALID_TOOL_ARGUMENTS/],
  [{presetName:'Ok',definition:validDefinition,biometric:'jaw-curve'},'avatar-bad-0003',/INVALID_TOOL_ARGUMENTS/]
 ])
  await assert.rejects(x.os.aura.invoke({credential:'alice',toolName:'avatar.save-preset',
   args,resourceOwner:'alice',idempotencyKey:key}),rejection);
 assert.equal(x.saves.length,0);
});

test('a lying storage adapter is not reported as a saved preset',async()=>{
 const x=make({saveAvatarPreset:async()=>({saved:false,presetId:'maybe'})});await x.os.start();
 const receipt=await x.os.aura.invoke({credential:'alice',toolName:'avatar.save-preset',
  args:{presetName:'Ghost',definition:validDefinition},resourceOwner:'alice',idempotencyKey:'avatar-lie-0001'});
 assert.equal((await x.os.tasks.runNext()).status,'failed');
 const value=await x.os.tasks.inspect({credential:'alice',jobId:receipt.jobId});
 assert.equal(value.result,null);
 assert.equal(value.code,'HANDLER_FAILED');
});

test('avatar tool registers only when a server adapter is configured',async()=>{
 const os=createOperatingSystem({
  now:()=>1000,ownerSubject:'owner-sub',
  verifyCredential:async()=>({verified:true,subject:'alice',expiresAt:2000}),
  getRoles:async()=>['user'],auditSink:async()=>true,
  userFeatures:{}
 });
 await os.start();
 assert.deepEqual(os.userFeatureRegistration.configured,[]);
 await assert.rejects(os.aura.invoke({credential:'alice',toolName:'avatar.save-preset',
  args:{presetName:'X',definition:validDefinition},resourceOwner:'alice',idempotencyKey:'avatar-none-0001'}),/UNKNOWN_TOOL/);
});

test('same idempotency key never duplicates a preset save',async()=>{
 const x=make();await x.os.start();
 const options={credential:'alice',toolName:'avatar.save-preset',
  args:{presetName:'Once',definition:validDefinition},resourceOwner:'alice',idempotencyKey:'avatar-unique-1'};
 const a=await x.os.aura.invoke(options),b=await x.os.aura.invoke(options);
 assert.equal(a.jobId,b.jobId);
 await x.os.tasks.runNext();
 assert.equal(x.saves.length,1);
 await assert.rejects(x.os.aura.invoke({...options,args:{presetName:'Different',definition:validDefinition}}),/IDEMPOTENCY_CONFLICT/);
});
