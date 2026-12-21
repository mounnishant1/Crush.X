/* Crush.X Reels playback ownership and viewport policy. No backend mutations. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CrushXReelsQuality = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
  function fitMedia(w, h, stageW, stageH) {
    if (![w,h,stageW,stageH].every(n => Number.isFinite(n) && n > 0)) return 'contain';
    // Fill near-matching vertical media, but never crop landscape or square videos.
    const relative = (w / h) / (stageW / stageH);
    return w < h && relative >= .82 && relative <= 1.20 ? 'cover' : 'contain';
  }
  function swipeDirection(dx, dy, stageH, elapsed = 1000) {
    if (![dx,dy,stageH,elapsed].every(Number.isFinite) || stageH <= 0 || elapsed < 0 || Math.abs(dy) < Math.abs(dx)*1.3) return 0;
    const threshold = Math.max(44, Math.min(100, stageH * .13));
    return Math.abs(dy) >= threshold || (Math.abs(dy) >= 42 && elapsed <= 230 && Math.abs(dy)/Math.max(elapsed,1) >= .4) ? (dy < 0 ? 1 : -1) : 0;
  }
  function nextIndex(index, direction, count) {
    return count > 0 ? clamp(index + Math.sign(direction), 0, count - 1) : -1;
  }
  function preloadMode(index, active, count, constrained = false) {
    if (index < 0 || index >= count) return 'none';
    if (index === active) return 'auto';
    if (!constrained && index === active + 1) return 'auto';
    if (!constrained && index === active - 1) return 'metadata';
    return 'none';
  }
  function createWheelGate() {
    let last = -Infinity, distance = 0, direction = 0, consumed = false;
    return (delta, now) => {
      if (!Number.isFinite(delta) || !delta || !Number.isFinite(now)) return 0;
      if (now - last > 190) { distance = 0; direction = 0; consumed = false; }
      last = now;
      if (consumed) return 0;
      if (Math.sign(delta) !== direction) { direction = Math.sign(delta); distance = 0; }
      distance += Math.abs(delta);
      if (distance < 35) return 0;
      consumed = true;
      return direction;
    };
  }
  function seekFraction(time, duration) {
    return Number.isFinite(duration) && duration > 0 && Number.isFinite(time) ? clamp(time / duration, 0, 1) : 0;
  }
  function createOwner({ count, play, pause, preload, show, reset = () => {} }) {
    let index = -1, revision = 0, disposed = false, suspended = false, wanted = true;
    function allowed(i, token = revision) { return !disposed && !suspended && wanted && i === index && token === revision; }
    function stopAll(except = -1) { for (let i=0;i<count;i++) if(i!==except) pause(i); }
    function start() {
      if (!allowed(index)) return;
      const target=index, token=++revision;
      stopAll(target);
      // A stale promise may resolve after rapid swipe or teardown: stop only if that
      // video is no longer the currently permitted owner, not a newer request for it.
      Promise.resolve().then(() => {
        if (allowed(target,token)) return play(target, () => allowed(target,token));
      }).catch(() => {}).finally(() => {
        if (!allowed(target)) pause(target);
      });
    }
    function select(i, { paused=false, restart=true } = {}) {
      if (disposed || !Number.isInteger(i) || i<0 || i>=count || i===index) return false;
      ++revision; stopAll();
      if (index >= 0 && restart) reset(index);
      index=i; wanted=!paused;
      preload(index); show(index); start(); return true;
    }
    function toggle() {
      if (disposed || index<0 || suspended) return false;
      wanted=!wanted; ++revision;
      if(wanted) start(); else stopAll();
      return wanted;
    }
    function suspend(value) {
      if (disposed || suspended===!!value) return;
      suspended=!!value; ++revision;
      if(suspended) stopAll(); else start();
    }
    function retry() { if(!disposed && index>=0){wanted=true; ++revision; start();} }
    function dispose() { if(disposed)return; disposed=true; ++revision; stopAll(); }
    return { select, toggle, suspend, retry, dispose, allowed, get index(){return index;}, get wanted(){return wanted;} };
  }
  function mount(deck, options = {}) {
    const doc = deck.ownerDocument, win = doc.defaultView;
    const slides = [...deck.querySelectorAll('[data-reel-slide]')];
    const videos = slides.map(s=>s.querySelector('[data-reel-video]'));
    if (!slides.length) return null;
    const abort = new AbortController(), signal=abort.signal;
    const on=(el,name,fn,opts={})=>el?.addEventListener(name,fn,{...opts,signal});
    const status = slides.map(s=>s.querySelector('[data-rq-status]'));
    const buttons = slides.map(s=>s.querySelector('[data-rq-action]'));
    const seeks = slides.map(s=>s.querySelector('[data-reel-progress]'));
    const timers = new Map(), failed = new Set(), ready = new Set(), blocked = new Set();
    const constrained = ()=>!!(win.navigator.connection?.saveData || /(^|-)2g$/.test(win.navigator.connection?.effectiveType||''));
    let gesture = null, suppressUntil=0, modal=false, dead=false, temporaryHold=false;
    let tapTimer=null, holdTimer=null;
    const now=()=>win.performance.now();
    function clear(i) { if(timers.has(i)){win.clearTimeout(timers.get(i));timers.delete(i);} }
    function state(i, value, label='', action='') {
      slides[i].dataset.rqState=value;
      if (status[i]) {status[i].textContent=label;status[i].hidden=!label;}
      if (buttons[i]) {buttons[i].textContent=action;buttons[i].hidden=!action;buttons[i].setAttribute('aria-label',action||'Playback');}
    }
    function fit(i) {
      const v=videos[i] || slides[i].querySelector('.reel-visual img');
      if(v) v.style.objectFit=fitMedia(v.videoWidth||v.naturalWidth,v.videoHeight||v.naturalHeight,deck.clientWidth,deck.clientHeight);
    }
    function sync(i) {
      const v=videos[i], s=seeks[i]; if(!v||!s)return;
      s.disabled=!Number.isFinite(v.duration)||v.duration<=0;
      if(!s.matches(':active')) s.value=String(Math.round(seekFraction(v.currentTime,v.duration)*1000));
      s.style.setProperty('--rq-progress', (Number(s.value)/10)+'%');
    }
    function load(i, mode) {
      const v=videos[i]; if(!v)return;
      v.preload=mode;
      if(mode==='none') {
        if(v.hasAttribute('src')) {v.pause();v.removeAttribute('src');v.load();ready.delete(i);v.classList.remove('rq-frame');}
        return;
      }
      if(!v.hasAttribute('src') && v.dataset.rqSource && !failed.has(i)){
        v.src=v.dataset.rqSource; v.load();
      }
    }
    function fail(i, label='Video unavailable') {
      failed.add(i);pause(i);state(i,'error',label,'Retry');
    }
    function buffering(i) {
      if(i!==owner.index||failed.has(i)||blocked.has(i)||!owner.wanted||timers.has(i))return;
      state(i,'buffering','Loading video…');
      timers.set(i,win.setTimeout(()=>{timers.delete(i);if(i===owner.index&&owner.wanted&&(videos[i]?.readyState<3||videos[i]?.paused))fail(i,'Video is taking too long');},12000));
    }
    function pause(i) {clear(i);const v=videos[i];if(v){v.dataset.rqAllowed='0';v.pause();v.muted=true;}}
    async function play(i, valid) {
      const v=videos[i]; if(!v||!valid())return;
      if(failed.has(i)){state(i,'error','Video unavailable','Retry');return;}
      if(!v.dataset.rqSource){fail(i);return;}
      blocked.delete(i);
      v.dataset.rqAllowed='1';
      v.muted=!options.soundEnabled?.(); v.playsInline=true;
      if(v.readyState<3) buffering(i);
      try {await v.play();}
      catch(error){
        if(!valid())return;
        // Autoplay policies: muted fallback only for NotAllowedError.
        if(error?.name==='NotAllowedError'&&!v.muted){
          v.muted=true; options.onMutedFallback?.();
          try {await v.play();} catch(e){if(valid()){pause(i);blocked.add(i);state(i,'blocked','','Play');} }
        } else if(error?.name==='NotAllowedError'||error?.name==='AbortError'){
          pause(i);blocked.add(i);state(i,'blocked','','Play');
        } else {fail(i);}
      }
    }
    function position(i){if(deck.clientHeight>0)deck.scrollTop=i*deck.clientHeight;}
    const owner = createOwner({
      count: slides.length, play, pause,
      preload(active){videos.forEach((v,i)=>load(i,preloadMode(i,active,slides.length,constrained())));},
      show(active){
        win.clearTimeout(tapTimer);tapTimer=null;
        if(slides.some((s,i)=>i!==active&&s.contains(doc.activeElement)))deck.focus({preventScroll:true});
        slides.forEach((s,i)=>{s.inert=i!==active;s.setAttribute('aria-hidden',String(i!==active));if(i!==active)clear(i);});
        // Focus never scrolls the deck to an off-screen item.
        position(active);
        if(videos[active]) {if(failed.has(active))state(active,'error','Video unavailable','Retry');else if(!ready.has(active))state(active,'loading','Loading video…');}
        else state(active,'image');
        options.onSelect?.(slides[active].dataset.reelSlide);
      },
      reset(i){const v=videos[i];if(v&&v.readyState>0)try{v.currentTime=0;}catch{}}
    });
    videos.forEach((v,i)=>{
      if(!v)return;
      v.dataset.rqAllowed='0';v.controls=false;v.removeAttribute('controls');v.removeAttribute('autoplay');
      v.muted=true;v.playsInline=true;
      const markFrame=()=>{if(v.readyState>=2){ready.add(i);v.classList.add('rq-frame');fit(i);}};
      on(v,'loadedmetadata',()=>{fit(i);sync(i);});
      on(v,'loadeddata',markFrame);
      on(v,'playing',()=>{if(!owner.allowed(i)||v.dataset.rqAllowed!=='1'||failed.has(i)){v.pause();return;}clear(i);failed.delete(i);blocked.delete(i);markFrame();state(i,'playing');});
      on(v,'play',()=>{if(!owner.allowed(i)||v.dataset.rqAllowed!=='1')v.pause();});
      on(v,'waiting',()=>{if(owner.allowed(i))buffering(i);});
      on(v,'stalled',()=>{if(owner.allowed(i)&&v.readyState<3)buffering(i);});
      on(v,'pause',()=>{if(i===owner.index&&!owner.wanted&&!failed.has(i)&&!blocked.has(i))state(i,'paused','','Play');});
      on(v,'error',()=>{if(v.hasAttribute('src'))fail(i);});
      on(v,'timeupdate',()=>sync(i));
      on(v,'durationchange',()=>sync(i));
      on(seeks[i],'input',()=>{if(i===owner.index&&Number.isFinite(v.duration)&&v.duration>0){try{v.currentTime=Number(seeks[i].value)/1000*v.duration;}catch{}sync(i);}});
      on(buttons[i],'click',()=>{
        if(i!==owner.index)return;
        if(failed.delete(i)){if(!v.dataset.rqSource){fail(i);return;}v.classList.remove('rq-frame');ready.delete(i);v.src=v.dataset.rqSource;v.load();state(i,'loading','Loading video…');owner.retry();}
        else if(blocked.delete(i))owner.retry();
        else {owner.toggle();if(!owner.wanted)state(i,'paused','','Play');}
      });
      sync(i);
    });
    slides.forEach((s,i)=>{
      const visual=s.querySelector('.reel-visual');
      const image=visual?.querySelector('img');
      on(image,'load',()=>fit(i)); if(image?.complete)fit(i);
      on(image,'error',()=>state(i,'error','Image unavailable'));
      on(visual,'pointerdown',e=>{
        if(!e.isPrimary && gesture){finish({pointerId:gesture.id},true);suppressUntil=now()+350;return;}
        if(i!==owner.index||!e.isPrimary||e.button!==0||e.target.closest('button,input'))return;
        gesture={id:e.pointerId,x:e.clientX,y:e.clientY,at:now(),index:i};
        try{visual.setPointerCapture?.(e.pointerId);}catch{}
        const v=videos[i];
        if(v&&owner.wanted&&!v.paused&&!failed.has(i)&&!blocked.has(i)){
          holdTimer=win.setTimeout(()=>{
            if(!gesture||gesture.axis||gesture.index!==i)return;
            gesture.held=true;
            if(gesture.y<visual.getBoundingClientRect().top+visual.clientHeight/2){gesture.rate=v.playbackRate;v.playbackRate=2;}
            else {temporaryHold=true;visibility();}
          },240);
        }
      });
      on(visual,'pointermove',e=>{
        if(!gesture||gesture.id!==e.pointerId)return;
        const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
        if(!gesture.axis && Math.max(Math.abs(dx),Math.abs(dy))>=9){
          gesture.axis=Math.abs(dy)>Math.abs(dx)*1.3?'y':'x';
          win.clearTimeout(holdTimer);
          if(gesture.rate){videos[i].playbackRate=gesture.rate;gesture.rate=null;}
          if(temporaryHold){temporaryHold=false;visibility();}
        }
        if(gesture.axis==='y'){
          const h=deck.clientHeight;deck.scrollTop=clamp(gesture.index*h-dy,Math.max(0,gesture.index-1)*h,Math.min(slides.length-1,gesture.index+1)*h);
        }
      });
      function finish(e,cancel){
        if(!gesture||gesture.id!==e.pointerId)return;
        const g=gesture;gesture=null;win.clearTimeout(holdTimer);
        if(g.rate&&videos[i])videos[i].playbackRate=g.rate;
        if(temporaryHold){temporaryHold=false;visibility();}
        if(g.axis||g.held||cancel){suppressUntil=now()+350;}
        const direction=!cancel&&g.axis==='y'?swipeDirection(e.clientX-g.x,e.clientY-g.y,deck.clientHeight,now()-g.at):0;
        if(direction){win.clearTimeout(tapTimer);tapTimer=null;owner.select(nextIndex(g.index,direction,slides.length));}
        position(owner.index);
      }
      on(visual,'pointerup',e=>finish(e,false));on(visual,'pointercancel',e=>finish(e,true));on(visual,'lostpointercapture',e=>finish(e,true));
      on(visual,'click',e=>{
        if(i!==owner.index||now()<suppressUntil||e.target.closest('button,input'))return;
        if(tapTimer!==null){
          win.clearTimeout(tapTimer);tapTimer=null;
          const like=s.querySelector('[data-like]');if(like?.getAttribute('aria-pressed')==='false')like.click();
          return;
        }
        if(!videos[i]){tapTimer=win.setTimeout(()=>{tapTimer=null;},220);return;}
        if(failed.has(i)||blocked.has(i)){buttons[i]?.click();return;}
        tapTimer=win.setTimeout(()=>{tapTimer=null;if(i!==owner.index||dead||modal)return;owner.toggle();if(!owner.wanted)state(i,'paused','','Play');},220);
      });
    });
    const wheel=createWheelGate();
    on(deck,'wheel',e=>{
      if(e.ctrlKey||e.target.closest('button,input,textarea,select,dialog,.reel-rail,.caption-expanded .reel-caption')||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
      e.preventDefault();
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?deck.clientHeight:1);
      const d=wheel(delta,now());if(d)owner.select(nextIndex(owner.index,d,slides.length));
    },{passive:false});
    on(deck,'keydown',e=>{
      if(e.target!==deck||!['ArrowDown','ArrowUp',' ','Enter'].includes(e.key))return;
      e.preventDefault();
      if(e.key==='ArrowDown'||e.key==='ArrowUp')owner.select(nextIndex(owner.index,e.key==='ArrowDown'?1:-1,slides.length));
      else if(videos[owner.index]){owner.toggle();if(!owner.wanted)state(owner.index,'paused','','Play');}
    });
    const visibility=()=>owner.suspend(doc.hidden||modal||temporaryHold);
    on(doc,'visibilitychange',visibility);
    on(win,'pagehide',()=>owner.suspend(true));
    on(win,'pageshow',visibility);
    const mutation=new win.MutationObserver(()=>{modal=!!doc.querySelector('dialog[open]');visibility();});
    mutation.observe(doc.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
    const nav=doc.querySelector('.bottom-nav');
    function measureNav(){if(nav?.offsetHeight)doc.body.style.setProperty('--rq-nav-height',nav.offsetHeight+'px');}
    measureNav();
    const resize=()=>{if(!dead){measureNav();if(!gesture)position(owner.index);slides.forEach((s,i)=>fit(i));}};
    const observer=win.ResizeObserver?new win.ResizeObserver(resize):null;observer?.observe(deck);if(nav)observer?.observe(nav);on(win,'resize',resize);
    const start=Math.max(0,slides.findIndex(s=>s.dataset.reelSlide===options.initial?.id));
    const initVideo=videos[start];
    if(initVideo&&slides[start].dataset.reelSlide===options.initial?.id&&Number.isFinite(options.initial?.time)&&options.initial.time>0){
      const restore=()=>{if(owner.index===start&&initVideo.duration>0)try{initVideo.currentTime=Math.min(options.initial.time,initVideo.duration-.05);}catch{}};
      on(initVideo,'loadedmetadata',restore,{once:true});
    }
    owner.suspend(doc.hidden||!!doc.querySelector('dialog[open]'));
    const restorePause=slides[start].dataset.reelSlide===options.initial?.id&&!!options.initial?.paused;
    owner.select(start,{paused:restorePause});
    if(restorePause&&initVideo)state(start,'paused','','Play');
    return {
      selectById(id){const i=slides.findIndex(s=>s.dataset.reelSlide===id);return i>=0&&owner.select(i);},
      snapshot(){const i=owner.index;return {id:slides[i]?.dataset.reelSlide,time:videos[i]?.currentTime||0,paused:!owner.wanted};},
      dispose(){if(dead)return;dead=true;win.clearTimeout(tapTimer);win.clearTimeout(holdTimer);abort.abort();mutation.disconnect();observer?.disconnect();owner.dispose();videos.forEach((v,i)=>{clear(i);if(v?.hasAttribute('src')){v.removeAttribute('src');v.load();}});}
    };
  }
  return Object.freeze({ fitMedia, swipeDirection, nextIndex, preloadMode, createWheelGate, seekFraction, createOwner, mount });
});
