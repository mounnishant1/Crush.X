import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {openRepository} from '../server/repository.mjs';
import {createHighlightsHttpHandler,makeRateLimiter} from '../server/http.mjs';
import {createCoverNormalizer} from '../server/normalize-cover.mjs';
const photo=readFileSync(new URL('../demo/media/golden.jpg',import.meta.url));
const photo2=readFileSync(new URL('../demo/media/night.jpg',import.meta.url));
const create={type:'create',title:'Weekend',requestId:'create1',storyIds:['s1','s2']};
const make=async(t,{rateLimit}={})=>{
 const repo=openRepository(':memory:',{cursorSecret:'test-only-http-cursor-signing-secret-12345'});repo.setProfile('alice',{private:false});repo.setProfile('bob',{private:false});
 for(const [id,audience] of [['s1','public'],['s2','private']])repo.ingestStory('alice',{id,audience,status:'archived',media:{mime:'image/jpeg',bytes:photo}});
 // Test-only verification fixture; no production server accepts these tokens by default.
 const log=[];const handler=createHighlightsHttpHandler({repo,verifySession:async req=>{const match={'Bearer test-alice':'alice','Bearer test-bob':'bob'}[req.headers.authorization];return match?{verified:true,subject:match}:null;},authorizeMutation:async req=>req.headers['x-test-csrf']==='yes',normalizeCover:createCoverNormalizer(),...(rateLimit?{rateLimit}:{}),log:x=>log.push(x)});
 const server=createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port+'/v1/highlights';
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));repo.close();});
 const call=(path,{actor='alice',method='GET',body,headers={},csrf=true}={})=>fetch(base+path,{method,headers:{...(actor?{Authorization:'Bearer test-'+actor}:{}),...(method==='POST'&&csrf?{'x-test-csrf':'yes'}:{}),...headers},body});
 const mutate=(command=create,opts={})=>call('/me/mutations',{method:'POST',body:JSON.stringify(command),headers:{'Content-Type':'application/json'},...opts});
 const makeH=async()=>{const res=await mutate();assert.equal(res.status,200);return res.json();};
 return {repo,call,mutate,makeH,log,base};
};
test('HTTP adapter cannot start without auth and mutation authorization',()=>assert.throws(()=>createHighlightsHttpHandler({repo:{}}),/required/));
test('HTTP authentication fails closed, CSRF check rejects writes',async t=>{const x=await make(t);assert.equal((await x.call('/profiles/alice/collections',{actor:null})).status,401);assert.equal((await x.mutate(create,{csrf:false})).status,403);assert.equal(x.repo.stats('alice').highlights,0);});
test('create/read/replay via actual HTTP with no foreign owner input',async t=>{const x=await make(t);const h=await x.makeH();const replay=await x.mutate();assert.deepEqual(await replay.json(),h);const visitor=await x.call('/profiles/alice/collections',{actor:'bob'});assert.equal(visitor.status,200);assert.match(visitor.headers.get('cache-control'),/no-store/);const result=await visitor.json();assert.deepEqual(result.items[0].storyIds,['s1']);assert.equal(result.items[0].stories[0].id,'s1');assert.ok(!JSON.stringify(result).includes('s2'));assert.equal((await x.mutate({...create,requestId:'p',ownerId:'bob'})).status,400);});
test('authenticated HTTP media retrieval rechecks access and supports bounded range',async t=>{const x=await make(t);const h=await x.makeH(),path='/profiles/alice/collections/'+h.id+'/stories/s1/media';const media=await x.call(path,{actor:'bob',headers:{Range:'bytes=0-15'}});assert.equal(media.status,206);assert.equal(media.headers.get('content-range'),'bytes 0-15/'+photo.length);assert.deepEqual(Buffer.from(await media.arrayBuffer()),photo.subarray(0,16));assert.equal((await x.call(path,{actor:'bob',headers:{Range:'bytes=999999999-'}})).status,416);assert.equal((await x.call(path,{actor:'bob',headers:{Range:'bytes=0-1,3-4'}})).status,416);const head=await x.call(path,{actor:'bob',method:'HEAD'});assert.equal(head.status,200);assert.equal((await head.arrayBuffer()).byteLength,0);assert.equal((await x.call(path.replace('s1','s2'),{actor:'bob'})).status,404);
 x.repo.setRelation('alice','bob',{blocked:true});assert.equal((await x.call(path,{actor:'bob'})).status,404);});
test('archive/restore and stale revision API; delete does not delete archive media',async t=>{const x=await make(t);const h=await x.makeH();const a=await x.mutate({type:'archive',id:h.id,expectedVersion:1,requestId:'arch'});assert.equal(a.status,200);assert.equal((await x.call('/profiles/alice/collections/'+h.id,{actor:'bob'})).status,404);assert.equal((await x.call('/profiles/alice/collections?archived=true',{actor:'bob'})).status,404);const r=await x.mutate({type:'restore',id:h.id,expectedVersion:2,requestId:'restore'});assert.equal(r.status,200);assert.equal((await x.mutate({type:'delete',id:h.id,expectedVersion:1,requestId:'stale'})).status,409);assert.equal((await x.mutate({type:'delete',id:h.id,expectedVersion:3,requestId:'del'})).status,200);assert.equal((await x.call('/me/archive/s1/media')).status,200);});
test('trusted decoder rejects spoofed image and returns sanitized persistent JPEG',async t=>{const x=await make(t);const upload=(bytes,key='img1',actor='alice')=>x.call('/me/covers',{actor,method:'POST',headers:{'Content-Type':'image/jpeg','Idempotency-Key':key},body:bytes});
 assert.equal((await upload(Buffer.from('not-an-image'),'fake')).status,400);const res=await upload(photo);assert.equal(res.status,200);const cover=await res.json();const copy=await upload(photo);assert.deepEqual(await copy.json(),cover);assert.equal((await upload(photo2)).status,409);const m=await x.call('/me/covers/'+cover.id+'/media');assert.equal(m.status,200);assert.equal(m.headers.get('content-type'),'image/jpeg');const bytes=Buffer.from(await m.arrayBuffer());assert.equal(bytes[0],255);assert.equal(bytes[1],216);assert.equal(bytes.at(-1),217);assert.equal((await x.call('/me/covers/'+cover.id+'/media',{actor:'bob'})).status,404);});
test('request receipt is owner-scoped and exposes only result metadata',async t=>{const x=await make(t);const h=await x.makeH();const r=await x.call('/me/receipts/create1');assert.deepEqual(await r.json(),{operation:'mutation',result:h});assert.equal((await x.call('/me/receipts/create1',{actor:'bob'})).status,404);});
test('malformed JSON, unsupported content type, invalid routes and bounded large request',async t=>{const x=await make(t);const malformed=await x.call('/me/mutations',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'});assert.equal(malformed.status,400);const oversized=await x.call('/me/mutations',{method:'POST',headers:{'Content-Type':'application/json'},body:'x'.repeat(40000)});assert.equal(oversized.status,413);const wrong=await x.call('/me/mutations',{method:'POST',headers:{'Content-Type':'text/plain'},body:'{}'});assert.equal(wrong.status,400);assert.equal((await x.call('/profiles/alice/collections?limit=-1')).status,400);assert.ok(x.log.every(e=>Object.keys(e).sort().join(',')==='code,status,trace'));});
test('rate limits isolate actor and write operations',async t=>{const x=await make(t,{rateLimit:makeRateLimiter({read:2,write:1,upload:1})});assert.equal((await x.call('/profiles/alice/collections')).status,200);assert.equal((await x.call('/profiles/alice/collections')).status,200);const limited=await x.call('/profiles/alice/collections');assert.equal(limited.status,429);assert.equal(limited.headers.get('retry-after'),'60');assert.equal((await x.call('/profiles/alice/collections',{actor:'bob'})).status,200);assert.equal((await x.mutate()).status,200);assert.equal((await x.mutate()).status,429);});
test('production client adapter uses real API pages, durable journal and owner-only controls',async t=>{
 const {createHttpHighlightsService}=await import('../src/http-service.mjs');
 const x=await make(t);const storage=new Map();const journal={async get(k){return storage.get(k)||null;},async set(k,v){storage.set(k,structuredClone(v));},async remove(k){storage.delete(k);}};
 const root=x.base?.replace('/v1/highlights','');
 // Retrieve loopback origin from the same harness (returned below).
 const service=createHttpHighlightsService({actorId:'alice',ownerId:'alice',baseURL:root,deepLink:(o,h)=>'https://crushx.example/h/'+o+'/'+h,journal,csrfHeaders:async()=>({Authorization:'Bearer test-alice','x-test-csrf':'yes'}),copyLink:async()=>{},shareExternal:async()=>{}});
 try{
  const initial=await service.snapshot();assert.equal(initial.archiveStoryIds.length,2);
  const h=await service.mutate(create);assert.equal((await service.pendingAction()).phase,'committed');
  const state=await service.snapshot();assert.equal(state.highlights[0].id,h.id);await service.acknowledgePending(h);assert.equal(await service.pendingAction(),null);
  const visitor=createHttpHighlightsService({actorId:'bob',ownerId:'alice',baseURL:root,deepLink:(o,h)=>'https://crushx.example/h/'+o+'/'+h,csrfHeaders:async()=>({Authorization:'Bearer test-bob'}),copyLink:async()=>{},shareExternal:async()=>{}});
  try{const s=await visitor.snapshot();assert.deepEqual(s.highlights[0].storyIds,['s1']);assert.equal(s.archiveStoryIds.length,0);assert.throws(()=>visitor.mutate(create),e=>e.code==='FORBIDDEN');}finally{visitor.destroy();}
 }finally{service.destroy();}
});
