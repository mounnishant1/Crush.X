import test from 'node:test';
import assert from 'node:assert/strict';
import {installProfileBridge} from '../src/github-profile-bridge.mjs';
const tick=()=>new Promise(r=>setImmediate(r));
function harness(){
 const create=()=>({children:[],textContent:'',replaceChildren(){this.children=[];},append(...children){this.children.push(...children);}});
 let slot=create(),observer,constructed=0,mounted=0,destroyed=0;
 const doc={documentElement:{},querySelector:()=>slot,createElement:create,addEventListener(){},removeEventListener(){}};
 class Observer{constructor(cb){observer=cb;}observe(){}disconnect(){}}
 const bridge=installProfileBridge({doc,Observer,makeService:ctx=>{constructed++;return ctx;},mount:()=>{mounted++;return {destroy(){destroyed++;},refresh:async()=>{},begin(){return 'begin';},back(){return true;}};}});
 return {bridge,replace:()=>{slot=create();observer();},get slot(){return slot;},get counts(){return {constructed,mounted,destroyed};}};
}
test('sample profile remains explicitly disconnected until verified host context',async()=>{const h=harness();await tick();assert.equal(h.counts.mounted,0);assert.match(h.slot.children[1].textContent,/Sample profiles/);await h.bridge.configure({resolveAuthenticatedProfile:async()=>({verified:false,actorId:'sample',ownerId:'sample'}),isCurrent:()=>true});assert.equal(h.counts.mounted,0);h.bridge.destroy();});
test('verified profile mounts, rerender replaces controller, logout destroys session',async()=>{const h=harness();await tick();await h.bridge.configure({resolveAuthenticatedProfile:async()=>({verified:true,actorId:'alice',ownerId:'bob'}),isCurrent:()=>true});assert.equal(h.counts.mounted,1);assert.equal(h.bridge.back(),true);h.replace();await tick();assert.equal(h.counts.mounted,2);assert.equal(h.counts.destroyed,1);await h.bridge.logout();assert.equal(h.counts.destroyed,2);assert.match(h.slot.children[1].textContent,/Sample profiles/);h.bridge.destroy();});
test('stale async profile context cannot mount after logout',async()=>{const h=harness();await tick();let resolve;const p=h.bridge.configure({resolveAuthenticatedProfile:()=>new Promise(r=>resolve=r),isCurrent:()=>true});await tick();await h.bridge.logout();resolve({verified:true,actorId:'alice',ownerId:'alice'});await p;assert.equal(h.counts.mounted,0);h.bridge.destroy();});
