'use strict';
// Step254: executable extraction tests against the shipping navigation handler.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '..', 'app-improvements.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'app-experience.css'), 'utf8')+'\n'+fs.readFileSync(path.join(__dirname, '..', 'reels-quality.css'), 'utf8');
const runtime=fs.readFileSync(path.join(__dirname,'..','reels-quality.js'),'utf8');
const {swipeDirection,nextIndex,createWheelGate}=require('../reels-quality.js');
function extractedFunction(start, end) {
  const i=app.indexOf(start),j=app.indexOf(end,i+start.length);
  assert.ok(i>=0 && j>i, 'live function boundaries must exist');
  return app.slice(i,j);
}
function navigationFixture() {
  const actions=[];
  const reels=[{id:'reel_one'},{id:'reel_two'},{id:'reel_three'}];
  const sandbox={reelPendingOpenId:null,
    getState:()=>({reels}),
    previewRanked:(_kind,list)=>[list[2],list[0]], // one is hidden, third is first
    navigate:tab=>actions.push(['navigate',tab]),
    appDialog:(title,body)=>actions.push(['dialog',title,body]),
    showLocalItem:id=>actions.push(['post',id])};
  const fn=extractedFunction('function openGridMedia(id) {','\nfunction showLocalItem');
  vm.runInNewContext(fn,sandbox);
  return {sandbox,actions};
}
test('Explore/Profile Reel uses the requested ID, not raw array index',()=>{
  const {sandbox,actions}=navigationFixture();
  sandbox.openGridMedia('reel_one');
  assert.equal(sandbox.reelPendingOpenId,'reel_one');
  assert.deepEqual(actions,[['navigate','reels']]);
  sandbox.openGridMedia('reel_three');
  assert.equal(sandbox.reelPendingOpenId,'reel_three');
});
test('filtered-out Reel cannot navigate to the wrong visible media',()=>{
  const {sandbox,actions}=navigationFixture();
  sandbox.openGridMedia('reel_two');
  assert.equal(sandbox.reelPendingOpenId,null);
  assert.equal(actions.length,1);
  assert.equal(actions[0][0],'dialog');
  assert.match(actions[0][1],/unavailable/);
});
test('post grid retains its separate media open route',()=>{
  const {sandbox,actions}=navigationFixture();
  sandbox.openGridMedia('post_100');
  assert.deepEqual(actions,[['post','post_100']]);
});
test('Reel deck preserves ID and playback snapshot after rerenders, account boundaries and logout',()=>{
  assert.match(app,/const priorReel = reelQuality\?\.snapshot\(\)/);
  assert.match(app,/const desiredId = reelPendingOpenId \|\| reelReturnId/);
  assert.match(app,/priorReel.id===desiredId && !reelOwnerChanged/);
  assert.match(runtime,/slides.findIndex\(s=>s.dataset.reelSlide===options.initial\?\.id\)/);
  assert.match(app,/reelPendingOpenId = null; reelReturnId = null/);
  assert.match(app,/reelAudioEnabled = false; reelPendingOpenId = null; reelReturnId = null/);
});
test('nested action rail and scrub own wheel scrolling',()=>{
  assert.match(runtime,/e.target.closest\('button,input,textarea,select,dialog,\.reel-rail/);
  assert.match(runtime,/e.preventDefault\(\)/);
});
test('keyboard, pointer cancellation and one-wheel-step remain wired',()=>{
  for (const phrase of ["on(deck,'keydown'","on(visual,'pointerdown'","on(visual,'pointerup'","on(visual,'pointercancel'","on(visual,'lostpointercapture'"]) assert.ok(runtime.includes(phrase),phrase);
  assert.equal(swipeDirection(10,-550,600),1);
  assert.equal(nextIndex(1,100,5),2);
  assert.equal(swipeDirection(200,-100,600),0);
  const wheel=createWheelGate();
  assert.deepEqual([wheel(40,0),wheel(100,20),wheel(100,180),wheel(40,390)],[1,0,0,1]);
});
test('Reel rail hit area and keyboard focus outline are accessible',()=>{
  assert.match(css,/\.reel-rail button \{ min-height:44px; \}/);
  assert.match(css,/\.reel-rail button:focus-visible/);
});
test('reduce motion bypasses smooth navigation and animation',()=>{
  assert.match(runtime,/deck.scrollTop=i\*deck.clientHeight/);
  assert.match(css,/@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css,/\.reels-deck \{ scroll-behavior: auto !important; \}/);
});
