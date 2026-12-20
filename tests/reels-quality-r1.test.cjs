'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {fitMedia,swipeDirection,nextIndex,preloadMode,createWheelGate,seekFraction,createOwner,mount}=require('../reels-quality.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('portrait covers near-aspect stage without shrinking to inset card',()=>assert.equal(fitMedia(1080,1920,360,650),'cover'));
test('landscape and square preserve content; large portrait mismatch preserves content',()=>{
  for(const [w,h] of [[1920,1080],[1080,1080],[1080,1350],[400,1500]])assert.equal(fitMedia(w,h,360,650),'contain');
});
test('invalid intrinsic dimensions use safe contain',()=>{for(const n of [NaN,0,-1,Infinity])assert.equal(fitMedia(n,1920,360,650),'contain');});
test('single committed vertical gesture advances exactly one',()=>{
  assert.equal(swipeDirection(22,-1200,650,180),1);
  assert.equal(swipeDirection(-14,320,650,280),-1);
  assert.equal(nextIndex(3,999,12),4);
  assert.equal(nextIndex(3,-999,12),2);
});
test('tiny or horizontal gestures do not change reel',()=>{
  for(const [x,y] of [[0,-12],[240,-130],[90,-100],[-340,91]])assert.equal(swipeDirection(x,y,650,500),0);
});
test('short fast vertical flick accepted, slow movement not',()=>{
  assert.equal(swipeDirection(0,-50,650,100),1);
  assert.equal(swipeDirection(0,-50,650,500),0);
});
test('first and last pin; empty input safe',()=>{
  assert.equal(nextIndex(0,-1,4),0);assert.equal(nextIndex(3,1,4),3);assert.equal(nextIndex(0,1,0),-1);
});
test('wheel momentum burst cannot advance a second reel',()=>{
  const gate=createWheelGate();
  assert.deepEqual([gate(10,0),gate(30,20),gate(900,180),gate(-900,300),gate(100,510)],[0,1,0,0,1]);
});
test('wheel reversals before commit clear old distance',()=>{
  const gate=createWheelGate();
  assert.deepEqual([gate(25,0),gate(-20,10),gate(-20,20)],[0,0,-1]);
});
test('preload bounded to current/next/prior metadata; data saver current only',()=>{
  assert.deepEqual(Array.from({length:8},(_,i)=>preloadMode(i,3,8)),['none','none','metadata','auto','auto','none','none','none']);
  assert.deepEqual(Array.from({length:5},(_,i)=>preloadMode(i,3,5,true)),['none','none','none','auto','none']);
});
test('progress calculations never produce invalid values',()=>{
  assert.equal(seekFraction(5,10),.5);assert.equal(seekFraction(12,10),1);assert.equal(seekFraction(-1,10),0);
  assert.equal(seekFraction(2,Infinity),0);assert.equal(seekFraction(NaN,10),0);
});
function ownerFixture(count=4){
  const active=new Set(),pending=[],calls=[];
  const owner=createOwner({count,
    play(i,check){calls.push(['play',i]);return new Promise(resolve=>pending.push({i,check,resolve:()=>{active.add(i);resolve();}}));},
    pause(i){active.delete(i);calls.push(['pause',i]);},
    preload(i){calls.push(['preload',i]);},show(i){calls.push(['show',i]);},reset(i){calls.push(['reset',i]);}
  }); return {owner,active,pending,calls};
}
test('one active owner and delayed old play cannot resurrect ghost audio',async()=>{
  const {owner,active,pending}=ownerFixture();
  owner.select(0);await tick();owner.select(1);await tick();
  pending[1].resolve();await tick();pending[0].resolve();await tick();
  assert.deepEqual([...active],[1]);assert.equal(owner.index,1);
});
test('rapid selection before asynchronous start cancels obsolete play request',async()=>{
  const {owner,pending}=ownerFixture();
  owner.select(0);owner.select(1);owner.select(2);await tick();
  assert.deepEqual(pending.map(x=>x.i),[2]);
});
test('stale promise for same reselected video must not pause current valid owner',async()=>{
  const {owner,active,pending}=ownerFixture();
  owner.select(0);await tick();owner.select(1);await tick();owner.select(0);await tick();
  pending[2].resolve();await tick();pending[0].resolve();await tick();pending[1].resolve();await tick();
  assert.deepEqual([...active],[0]);
});
test('background/modal suspend rejects delayed play and restores only desired owner',async()=>{
  const {owner,active,pending}=ownerFixture();
  owner.select(0);await tick();owner.suspend(true);
  pending[0].resolve();await tick();assert.equal(active.size,0);
  owner.suspend(false);await tick();pending[1].resolve();await tick();assert.deepEqual([...active],[0]);
});
test('explicit user pause remains paused through visibility changes',async()=>{
  const {owner,active,pending}=ownerFixture();
  owner.select(0);await tick();pending[0].resolve();await tick();
  owner.toggle();owner.suspend(true);owner.suspend(false);await tick();
  assert.equal(active.size,0);assert.equal(pending.length,1);assert.equal(owner.wanted,false);
});
test('restore paused identity does not autoplay; retry works',async()=>{
  const {owner,pending}=ownerFixture();owner.select(2,{paused:true});await tick();assert.equal(pending.length,0);
  owner.retry();await tick();assert.equal(pending[0].i,2);
});
test('departure resets the old media and stages selected index only',()=>{
  const {owner,calls}=ownerFixture();owner.select(1);owner.select(2);
  assert.ok(calls.some(x=>x[0]==='reset'&&x[1]===1));assert.deepEqual(calls.filter(x=>x[0]==='preload'),[['preload',1],['preload',2]]);
});
test('dispose cancels queued playback and delayed play',async()=>{
  const {owner,active,pending}=ownerFixture();owner.select(0);await tick();owner.dispose();pending[0].resolve();await tick();
  assert.equal(active.size,0);assert.equal(owner.select(1),false);assert.equal(owner.allowed(0),false);
});
test('select same index or invalid target never reloads',()=>{
  const {owner,calls}=ownerFixture();assert.equal(owner.select(1),true);
  for(const i of [1,-1,4,NaN,1.5])assert.equal(owner.select(i),false);
  assert.deepEqual(calls.filter(x=>x[0]==='show'),[['show',1]]);
});
// Mount execution against deterministic DOM/media doubles (not a physical browser).
class El extends EventTarget {
  constructor(dataset={}){super();this.dataset=dataset;this.attrs=new Map();this.hidden=false;this.style={setProperty(){}};this.classList={add(){},remove(){}};this.value='0';this.clientHeight=650;this.clientWidth=360;this.offsetHeight=63;this.children=new Map();}
  querySelector(key){return this.children.get(key)||null;}
  querySelectorAll(){return [];}
  matches(){return false;}
  closest(){return null;}
  contains(){return false;}
  focus(){}
  setAttribute(k,v){this.attrs.set(k,String(v));}
  getAttribute(k){return this.attrs.get(k)||null;}
  hasAttribute(k){return this.attrs.has(k);}
  removeAttribute(k){this.attrs.delete(k);}
  emit(name,extra={}){const e=new Event(name,{cancelable:true});Object.assign(e,extra);this.dispatchEvent(e);return e;}
  click(){this.emit('click');}
}
class Vid extends El {
  constructor(id,source){super({reelVideo:id,rqSource:source});this.readyState=0;this.currentTime=0;this.duration=30;this.paused=true;this.videoWidth=1080;this.videoHeight=1920;this.playbackRate=1;this.plays=0;this.loads=0;this.muted=true;}
  set src(v){this.setAttribute('src',v);}
  get src(){return this.getAttribute('src');}
  load(){this.loads++;}
  pause(){this.paused=true;this.emit('pause');}
  async play(){this.plays++;if(this.reject)throw Object.assign(new Error(this.reject),{name:this.reject});this.paused=false;this.readyState=4;this.emit('loadeddata');this.emit('play');if(!this.paused)this.emit('playing');}
}
function fixture(opts={}){
  const doc=new El(),win=new El(),deck=new El(),nav=new El();
  doc.body=new El();doc.activeElement=null;doc.hidden=false;doc.defaultView=win;
  doc.querySelector=(s)=>s==='.bottom-nav'?nav:null;
  win.performance={now:()=>0};win.navigator={connection:{saveData:!!opts.saveData}};
  win.setTimeout=setTimeout;win.clearTimeout=clearTimeout;
  win.MutationObserver=class{constructor(fn){this.fn=fn;}observe(){}disconnect(){}};
  win.ResizeObserver=class{observe(){}disconnect(){}};
  deck.ownerDocument=doc;
  const slides=Array.from({length:5},(_,i)=>{
    const s=new El({reelSlide:'r'+i}),v=new Vid('r'+i,'https://media.example/r'+i+'.mp4'),visual=new El();
    s.children.set('[data-reel-video]',v);s.children.set('.reel-visual',visual);
    for(const key of ['[data-rq-status]','[data-rq-action]','[data-reel-progress]'])s.children.set(key,new El());
    return s;
  });
  deck.querySelectorAll=()=>slides;
  const videos=slides.map(s=>s.querySelector('[data-reel-video]'));
  if(opts.reject)videos[0].reject=opts.reject;
  return {deck,doc,win,slides,videos,run:()=>mount(deck,opts)};
}
test('mounted player attaches only bounded sources; active plays and ready frame displayed',async()=>{
  const f=fixture(),session=f.run();try{await tick();
    assert.equal(f.videos[0].plays,1);assert.equal(f.videos[1].plays,0);
    assert.deepEqual(f.videos.map(v=>v.hasAttribute('src')),[true,true,false,false,false]);
    assert.equal(f.slides[0].dataset.rqState,'playing');assert.equal(f.slides[1].inert,true);
    assert.equal(f.videos[0].controls,false);
  }finally{session.dispose();}
});
test('mounted explicit selection releases distant source and starts next at zero',async()=>{
  const f=fixture(),session=f.run();try{await tick();f.videos[0].currentTime=18;
    session.selectById('r3');await tick();
    assert.equal(session.snapshot().id,'r3');assert.equal(f.deck.scrollTop,1950);
    assert.equal(f.videos[0].paused,true);assert.equal(f.videos[0].currentTime,0);
    assert.deepEqual(f.videos.map(v=>v.hasAttribute('src')),[false,false,true,true,true]);
    assert.equal(f.videos[3].paused,false);
  }finally{session.dispose();}
});
test('mounted data saver attaches current only',async()=>{
  const f=fixture({saveData:true}),session=f.run();try{await tick();assert.deepEqual(f.videos.map(v=>v.hasAttribute('src')),[true,false,false,false,false]);}finally{session.dispose();}
});
test('mounted safe failure UI and retry action recover after rejected decode',async()=>{
  const f=fixture({reject:'NotSupportedError'}),session=f.run();try{await tick();
    assert.equal(f.slides[0].dataset.rqState,'error');assert.equal(f.slides[0].querySelector('[data-rq-action]').textContent,'Retry');
    f.videos[0].reject=null;f.slides[0].querySelector('[data-rq-action]').click();await tick();assert.equal(f.slides[0].dataset.rqState,'playing');
  }finally{session.dispose();}
});
test('mounted autoplay denial shows explicit Play action',async()=>{
  const f=fixture({reject:'NotAllowedError'}),session=f.run();try{await tick();
    assert.equal(f.slides[0].dataset.rqState,'blocked');assert.equal(f.slides[0].querySelector('[data-rq-action]').textContent,'Play');
  }finally{session.dispose();}
});
test('mounted background stops audio; foreground resumes only current',async()=>{
  const f=fixture(),session=f.run();try{await tick();
    f.doc.hidden=true;f.doc.emit('visibilitychange');assert.equal(f.videos[0].paused,true);
    f.doc.hidden=false;f.doc.emit('visibilitychange');await tick();assert.equal(f.videos[0].paused,false);assert.equal(f.videos.filter(v=>!v.paused).length,1);
  }finally{session.dispose();}
});
test('mounted seek slider updates only active media and teardown unloads all sources',async()=>{
  const f=fixture(),session=f.run();await tick();
  const seek=f.slides[0].querySelector('[data-reel-progress]');seek.value='500';seek.emit('input');
  assert.equal(f.videos[0].currentTime,15);
  session.dispose();assert.ok(f.videos.every(v=>v.paused&&!v.hasAttribute('src')));
});
test('mounted requested identity and paused snapshot are restored; missing ID does not inherit time or pause',async()=>{
  const f=fixture({initial:{id:'r3',paused:true,time:8}}),s=f.run();try{await tick();assert.equal(s.snapshot().id,'r3');assert.equal(s.snapshot().paused,true);assert.equal(f.videos[3].plays,0);f.videos[3].emit('loadedmetadata');assert.equal(f.videos[3].currentTime,8);}finally{s.dispose();}
  const g=fixture({initial:{id:'missing',paused:true,time:8}}),t=g.run();try{await tick();assert.equal(t.snapshot().paused,false);assert.equal(g.videos[0].currentTime,0);}finally{t.dispose();}
});
test('shipping renderer has one custom seek, lazy source and no native controls',()=>{
  const app=fs.readFileSync(path.join(__dirname,'..','app-improvements.js'),'utf8');
  const html=app.slice(app.indexOf('renderReels = function'),app.indexOf('function toggleLocalRepost'));
  assert.equal((html.match(/data-reel-progress=/g)||[]).length,1);
  assert.match(html,/data-rq-source=/);assert.doesNotMatch(html,/<video[^>]+\bcontrols\b/);
  assert.match(html,/data-rq-comments=/);assert.doesNotMatch(html,/data-comment-input=/);
});
test('shipping comments sheet updates existing count without re-rendering the player',()=>{
  const app=fs.readFileSync(path.join(__dirname,'..','app-improvements.js'),'utf8');
  const sheet=app.slice(app.indexOf('function openReelComments'),app.indexOf('function bindReelControls'));
  assert.match(sheet,/state.currentUserId!==owner/);assert.match(sheet,/saveState\(state\)/);assert.doesNotMatch(sheet,/renderApp\(/);
  assert.match(sheet,/visualViewport/);
});
test('shipping HTML loads controller before renderer and CSS after inline rules',()=>{
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.ok(html.indexOf('src="./reels-quality.js"')<html.indexOf('src="./app-improvements.js"'));
  assert.ok(html.indexOf('href="./reels-quality.css"')>html.lastIndexOf('</style>'));
});
