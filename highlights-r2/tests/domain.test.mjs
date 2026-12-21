import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyState,applyCommand,projectHighlights,visibleStory,cropRect,cropOf,titleOf,toggleStory,eligibleStory,LIMITS} from '../src/domain.mjs';
const owner='alice', stories=[
  {id:'a',ownerId:owner,status:'archived',mediaStatus:'ready',retained:true,audience:'public'},
  {id:'b',ownerId:owner,status:'active',mediaStatus:'ready',retained:true,audience:'closeFriends'},
  {id:'c',ownerId:owner,status:'archived',mediaStatus:'ready',retained:true,audience:'private'},
  {id:'d',ownerId:'bob',status:'archived',mediaStatus:'ready',retained:true,audience:'public'},
  {id:'e',ownerId:owner,status:'deleted',mediaStatus:'ready',retained:false,audience:'public'},
  {id:'f',ownerId:owner,status:'archived',mediaStatus:'pending',retained:true,audience:'public'},
  {id:'g',ownerId:owner,status:'archived',mediaStatus:'ready',retained:true,audience:'followers'}
];
const assets=[{id:'x',ownerId:owner,status:'ready',kind:'highlight-cover'},{id:'y',ownerId:'bob',status:'ready',kind:'highlight-cover'},{id:'z',ownerId:owner,status:'pending',kind:'highlight-cover'}];
const ctx={actorId:owner,now:10,newId:'h',stories,assets};
const create={type:'create',title:'  Adventures  ',storyIds:['a','b','c','g'],requestId:'create1'};
const call=(state,command,context=ctx)=>applyCommand(state,context,command);
const fresh=()=>call(emptyState(),create).state;
const cmd=(type,extra={})=>({type,id:'h',expectedVersion:1,requestId:'req2',...extra});
const project=(state,viewer,extra={})=>projectHighlights(state,{ownerId:owner,viewer,stories,assets,...extra});
const throws=(fn,code)=>assert.throws(fn,e=>e.code===code);
test('create: title, default cover, immutable state, ordered selection',()=>{const before=emptyState(),out=call(before,create);assert.equal(before.highlights.length,0);assert.equal(out.state.highlights[0].title,'Adventures');assert.deepEqual(out.state.highlights[0].cover,{kind:'story',id:'a',crop:cropOf()});assert.deepEqual(out.state.highlights[0].storyIds,['a','b','c','g']);assert.equal(out.result.version,1);});
test('same create request replayed exactly once',()=>{const state=fresh(),out=call(state,create,{...ctx,newId:'another'});assert.equal(out.replayed,true);assert.equal(out.state.highlights.length,1);assert.equal(out.result.id,'h');});
test('reused request with altered payload rejected',()=>throws(()=>call(fresh(),{...create,title:'Mismatch'}),'IDEMPOTENCY'));
test('request IDs scoped to account',()=>{const r=call(fresh(),{...create,storyIds:['d']},{...ctx,actorId:'bob',newId:'other'});assert.equal(r.state.highlights.length,2);});
for(const [label,val,code] of [['blank',' ','TITLE'],['too long','a'.repeat(41),'TITLE'],['control characters','a\nq','TITLE'],['bidi control','a\u202eq','TITLE']])test('reject '+label,()=>throws(()=>titleOf(val),code));
test('grapheme names accept complex Unicode',()=>assert.equal(titleOf('  परिवार 🌟 '),'परिवार 🌟'));
for(const id of ['d','e','f','missing'])test('reject foreign/deleted/unready story '+id,()=>throws(()=>call(emptyState(),{...create,storyIds:[id]}),'STORY_UNAVAILABLE'));
test('reject empty selection',()=>throws(()=>call(emptyState(),{...create,storyIds:[]}),'SELECTION'));
test('reject duplicate story',()=>throws(()=>call(emptyState(),{...create,storyIds:['a','a']}),'SELECTION'));
test('reject excess stories',()=>throws(()=>call(emptyState(),{...create,storyIds:Array.from({length:101},(_,i)=>'s'+i)}),'SELECTION'));
for(const id of ['y','z','nope'])test('reject foreign/pending/nonexistent cover '+id,()=>throws(()=>call(emptyState(),{...create,cover:{kind:'asset',id,crop:cropOf()}}),'COVER'));
test('reject story cover not in selection',()=>throws(()=>call(emptyState(),{...create,storyIds:['a'],cover:{kind:'story',id:'b',crop:cropOf()}}),'COVER'));
test('accept owned ready custom cover',()=>assert.equal(call(emptyState(),{...create,cover:{kind:'asset',id:'x',crop:{x:.3,y:.7,zoom:2}}}).state.highlights[0].cover.id,'x'));
for(const crop of [{x:-1,y:.5,zoom:1},{x:.5,y:.5,zoom:5},{x:Infinity,y:.5,zoom:1},null])test('reject invalid crop '+JSON.stringify(crop),()=>throws(()=>cropOf(crop),'CROP'));
test('square crop center and bounds hold across aspect ratios and extreme pan',()=>{for(const [w,h]of [[1920,1080],[1080,1920],[500,500]])for(const x of [0,.5,1])for(const y of [0,.5,1])for(const zoom of [1,2,4]){const r=cropRect(w,h,{x,y,zoom});assert.ok(r.x>=0&&r.y>=0&&r.x+r.size<=w+.001&&r.y+r.size<=h+.001);assert.equal(r.size,Math.min(w,h)/zoom);}});
test('deselecting cover source selects a valid fallback',()=>{const d=toggleStory({storyIds:['a','b'],cover:{kind:'story',id:'a',crop:cropOf()}},'a');assert.deepEqual(d.storyIds,['b']);assert.equal(d.cover.id,'b');assert.equal(toggleStory(d,'b').cover,null);});
test('preserve custom cover when toggling story',()=>{const c={kind:'asset',id:'x',crop:cropOf()};assert.deepEqual(toggleStory({storyIds:['a'],cover:c},'b').cover,c);});
test('versioned edit updates title and membership',()=>{const h=call(fresh(),cmd('update',{title:'New',storyIds:['g','a'],cover:{kind:'story',id:'g',crop:cropOf()}})).state.highlights[0];assert.equal(h.version,2);assert.deepEqual(h.storyIds,['g','a']);assert.equal(h.title,'New');});
test('stale version rejects overwrite',()=>throws(()=>call(fresh(),cmd('archive',{expectedVersion:0})),'CONFLICT'));
test('non-owner cannot mutate by ID',()=>throws(()=>call(fresh(),cmd('delete'),{...ctx,actorId:'bob'}),'NOT_FOUND'));
test('archive hides from active profile, exposes only to owner',()=>{const s=call(fresh(),cmd('archive')).state;assert.equal(project(s,{id:owner}).length,0);assert.equal(project(s,{id:owner},{archived:true}).length,1);assert.equal(project(s,{id:'bob',profilePrivate:false},{archived:true}).length,0);});
test('restore returns to active profile',()=>{const a=call(fresh(),cmd('archive')).state;const r=call(a,cmd('restore',{requestId:'restore1',expectedVersion:2})).state;assert.equal(project(r,{id:owner})[0].status,'active');assert.equal(r.highlights[0].version,3);});
test('restore drops no-longer-available media and repairs cover',()=>{const a=call(fresh(),cmd('archive')).state;const r=call(a,cmd('restore',{requestId:'restore1',expectedVersion:2}),{...ctx,stories:stories.filter(s=>s.id!=='a')}).state;assert.equal(r.highlights[0].cover.id,'b');assert.ok(!r.highlights[0].storyIds.includes('a'));});
test('delete tombstone cannot restore; source archive untouched',()=>{const before=structuredClone(stories);const s=call(fresh(),cmd('delete')).state;assert.equal(s.highlights[0].status,'deleted');assert.deepEqual(stories,before);assert.equal(project(s,{id:owner}).length,0);throws(()=>call(s,cmd('restore',{requestId:'q',expectedVersion:2})),'NOT_FOUND');});
test('repeat archive request replays, not increments',()=>{const command=cmd('archive');const s=call(fresh(),command).state;assert.equal(call(s,command).result.version,2);});
test('public visitor gets only public story and cover',()=>{const h=project(fresh(),{id:'bob',profilePrivate:false})[0];assert.deepEqual(h.storyIds,['a']);assert.equal(h.cover.id,'a');});
test('private account non-follower and blocked followers denied',()=>{assert.equal(project(fresh(),{id:'bob',profilePrivate:true}).length,0);assert.equal(project(fresh(),{id:'bob',profilePrivate:false,follows:true,blocked:true}).length,0);});
test('follower can see public and followers stories only',()=>assert.deepEqual(project(fresh(),{id:'bob',profilePrivate:true,follows:true})[0].storyIds,['a','g']));
test('close friend can see close-friends stories, but not private stories',()=>assert.deepEqual(project(fresh(),{id:'bob',profilePrivate:true,follows:true,closeFriend:true})[0].storyIds,['a','b','g']));
test('hidden story policy removes entire highlight',()=>assert.equal(project(fresh(),{id:'bob',profilePrivate:false,hiddenStory:true}).length,0));
test('story-specific hide excludes IDs and falls back to allowed cover',()=>{const h=project(fresh(),{id:'bob',profilePrivate:false,follows:true,storyHiddenIds:['a']})[0];assert.deepEqual(h.storyIds,['g']);assert.equal(h.cover.id,'g');});
test('cover from restricted story not disclosed to public',()=>{const s=call(emptyState(),{...create,cover:{kind:'story',id:'b',crop:cropOf()}}).state;assert.equal(project(s,{id:'bob',profilePrivate:false})[0].cover.id,'a');});
test('fail closed if relationship profile privacy missing',()=>assert.equal(project(fresh(),{id:'bob'}).length,0));
test('only retained ready archive material eligible',()=>{assert.equal(eligibleStory({...stories[0],retained:false},owner),false);assert.equal(eligibleStory({...stories[0],mediaStatus:'removed'},owner),false);});
test('unavailable media is removed on subsequent projections',()=>assert.deepEqual(project(fresh(),{id:owner},{stories:stories.filter(s=>s.id==='g')})[0].storyIds,['g']));
test('highlight cap enforced',()=>{const st=emptyState();st.highlights=Array.from({length:LIMITS.highlights},(_,i)=>({id:'existing'+i,ownerId:owner,status:'archived'}));throws(()=>call(st,create),'LIMIT');});
