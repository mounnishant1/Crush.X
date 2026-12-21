/* Local-only social preview. No network mutations or account impersonation. */
let appFeedFilter = 'all';
let appProfileFilter = 'posts';
let appExploreFilter = 'all';
let appProfileUserId = null;
let captionDraft = '';
let storyViewerDialog = null;
let storyViewerTimer = null;
let storyViewerStories = [];
let storyViewerIndex = 0;
let storyViewerElapsed = 0;
let storyViewerLastTick = 0;
let storyViewerPaused = false;
let storyViewerHold = false;
let storyViewerSwipeUntil = 0;
let storyViewerStartX = null;
let storyViewerStartY = null;
let storyViewerPointerId = null;
let storyViewerMultiPointer = false;
// Story Motion X: one unified engine instance owns Story gestures/transitions.
let storyMotionController = null;
let storyMotionLastOpener = null;
function storyMotionSettings() {
  try { return window.StoryMotionX.getSettings((typeof getState === 'function' && getState().currentUserId) || 'me'); }
  catch (_) { return window.StoryMotionX.DEFAULT_SETTINGS; }
}
function storyMotionReduced() {
  try { return window.StoryMotionX.resolveReduced(storyMotionSettings(), window); } catch (_) { return false; }
}
function storyMotionSurface(index) {
  const story = storyViewerStories[index];
  if (!story) return null;
  try {
    const node = document.createElement('div');
    node.className = 'smx-story-surface';
    const img = document.createElement('img');
    img.src = safeMediaUrl(story.image) || '';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    node.appendChild(img);
    return node;
  } catch (_) { return null; }
}
function storyMotionReadiness(index) {
  const story = storyViewerStories[index];
  if (!story) return true;
  const url = safeMediaUrl(story.image) || '';
  if (!url) return true;
  // Synchronous fast path: already-decoded media keeps pointerup commits
  // synchronous (required by the production gesture contract).
  try {
    const probe = new Image();
    probe.src = url;
    if (probe.complete) return true;
  } catch (_) { return true; }
  return new Promise((resolve) => {
    const pending = new Image();
    const done = () => resolve(true);
    pending.onload = done;
    pending.onerror = done;
    try { pending.src = url; } catch (_) { done(); }
  });
}
function storyMotionAttach(dialog) {
  try { window.StoryMotionX.injectStyles(document); } catch (_) { /* noop */ }
  if (storyMotionController) { try { storyMotionController.destroy(); } catch (_) { /* noop */ } storyMotionController = null; }
  if (!window.StoryMotionX || !dialog) return null;
  try {
    storyMotionController = window.StoryMotionX.createController({
      document, window, host: dialog,
      getStyle: () => storyMotionSettings().style,
      getReduced: () => storyMotionReduced(),
      getHaptics: () => storyMotionSettings().haptics !== false,
      canCommit: (dir) => (dir > 0 ? true : storyViewerIndex > 0),
      renderFrom: () => storyMotionSurface(storyViewerIndex),
      renderTo: (dir) => storyMotionSurface(storyViewerIndex + dir),
      onCommit: (dir) => storyViewerMove(dir),
      readiness: (dir) => storyMotionReadiness(storyViewerIndex + dir),
      onDismiss: () => closeStoryViewer(),
      onMultiTouch: () => { storyViewerMultiPointer = true; },
      overlayParent: document.body
    });
  } catch (_) { storyMotionController = null; }
  return storyMotionController;
}
function storyMotionRelease(pointerId, clientX, clientY, blocked, dx, dy) {
  // Engine-unavailable fallback keeps the original swipe semantics exactly.
  const fallback = () => {
    if (!blocked && Number.isFinite(dx) && Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.2) storyViewerMove(dx < 0 ? 1 : -1);
  };
  if (!storyMotionController) return fallback();
  try { storyMotionController.releaseGesture({ pointerId, clientX, clientY, time: Date.now(), blocked: !!blocked }); }
  catch (_) { fallback(); }
}
function storyMotionOpenSettings() {
  try {
    window.StoryMotionX.openSettings({
      document, window,
      userId: (typeof getState === 'function' && getState().currentUserId) || 'me',
      host: storyViewerDialog || document.body
    });
  } catch (_) { /* noop */ }
}
function storyMotionAmbient() {
  if (!storyMotionController) return;
  try {
    const img = storyViewerDialog && storyViewerDialog.querySelector('[data-sv-stage] img');
    const color = window.StoryMotionX.ambientColor(img);
    if (color && storyViewerDialog) storyViewerDialog.style.setProperty('--smx-ambient', color);
  } catch (_) { /* canvas unreadable — keep default accent */ }
}
let storyViewerStatus = '';
let storyViewerDrafts = {};
const storyViewerDuration = 6500;
let reelQuality = null;
let reelRenderInitial = null;
let reelCommentOwnerId = null;
const reelCommentDrafts = new Map();
let reelAudioEnabled = false;
// Track the actual ranked Reel ID, never its index in unsorted sample state.
let reelPendingOpenId = null;
let reelReturnId = null;
const localCommentDrafts = Object.create(null);
let submittingCommentId = null;
const originalHome = renderHome;
const originalProfile = renderProfile;
const originalReels = renderReels;
const originalCreate = renderCreate;
const originalRepairEvents = bindRepairEvents;
const originalLogout = logout;
const originalRenderApp = renderApp;
const pcFilters = {Original:'none',Vivid:'saturate(1.55) contrast(1.12)',Warm:'sepia(.22) saturate(1.18)',Mono:'grayscale(1)'};
const pcRatios = {Original:'auto',Square:'1 / 1',Portrait:'4 / 5',Story:'9 / 16'};
function pcFresh() { return {filter:'Original',ratio:'Original',audience:'Everyone',location:'',tags:'',audioName:'',audioUrl:'',poll:false,pollQuestion:'',pollOne:'Yes',pollTwo:'No',hideLikes:false,hideComments:false,onlyProfile:false,aiLabel:false,moreOpen:false}; }
let pcDraft = pcFresh();


// Step 6 is a browser-local preview, NOT a connected messenger or WebRTC calling service.
const cxVoiceDrafts = new Map();
let cxLocalMessagingOwnerId = null;
let cxGroupDraft = { open: false, members: [], note: '', saved: false };
let cxVoiceRecorder = null, cxVoiceStream = null, cxVoiceChunks = [], cxVoiceChatId = null;
let cxVoiceToken = 0, cxVoiceTimer = null, cxVoiceNotice = '';
const cxVoiceMaxMs = 30000, cxVoiceMaxBytes = 5 * 1024 * 1024;

function cxVoiceReleaseStream() {
  if (cxVoiceTimer !== null) { clearTimeout(cxVoiceTimer); cxVoiceTimer = null; }
  if (cxVoiceStream) {
    for (const track of cxVoiceStream.getTracks()) track.stop();
    cxVoiceStream = null;
  }
}
function cxVoiceDiscardActive() {
  ++cxVoiceToken;
  if (cxVoiceRecorder) {
    cxVoiceRecorder.ondataavailable = null;
    cxVoiceRecorder.onstop = null;
    cxVoiceRecorder.onerror = null;
    try { if (cxVoiceRecorder.state !== 'inactive') cxVoiceRecorder.stop(); } catch {}
    cxVoiceRecorder = null;
  }
  cxVoiceChunks = [];
  cxVoiceChatId = null;
  cxVoiceReleaseStream();
}
function cxVoiceStatus(message) {
  cxVoiceNotice = message;
  const element = document.querySelector('[data-cx-voice-status]');
  if (element) element.textContent = message;
}
async function cxVoiceStart() {
  const state = getState(), recipient = state.chatUserId;
  if (state.activeTab !== 'messages' || !recipient || cxVoiceRecorder || cxVoiceStream) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder !== 'function') {
    cxVoiceStatus('Audio recording is unsupported here. No voice message was sent.');
    return;
  }
  const token = ++cxVoiceToken;
  cxVoiceStatus('Requesting microphone access for a local recording…');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (token !== cxVoiceToken || getState().chatUserId !== recipient || getState().activeTab !== 'messages') {
      stream.getTracks().forEach(track => track.stop()); return;
    }
    cxVoiceStream = stream;
    cxVoiceChunks = [];
    cxVoiceChatId = recipient;
    const recorder = new MediaRecorder(stream);
    cxVoiceRecorder = recorder;
    recorder.ondataavailable = event => { if (token === cxVoiceToken && event.data?.size) cxVoiceChunks.push(event.data); };
    recorder.onerror = () => {
      if (token !== cxVoiceToken) return;
      cxVoiceDiscardActive();
      cxVoiceStatus('Recording failed. No audio was sent or saved.');
    };
    recorder.onstop = () => {
      if (token !== cxVoiceToken) return;
      const blob = new Blob(cxVoiceChunks, { type: recorder.mimeType || 'audio/webm' });
      const id = cxVoiceChatId;
      cxVoiceRecorder = null; cxVoiceChunks = []; cxVoiceChatId = null;
      cxVoiceReleaseStream();
      if (blob.size === 0 || blob.size > cxVoiceMaxBytes || !id) {
        cxVoiceStatus('Recording empty or over 5 MB. Please retry.');
        return;
      }
      const previous = cxVoiceDrafts.get(id);
      if (previous) URL.revokeObjectURL(previous);
      cxVoiceDrafts.set(id, URL.createObjectURL(blob));
      cxVoiceStatus('Voice draft recorded locally. Nothing has been sent.');
      if (getState().activeTab === 'messages' && getState().chatUserId === id) renderApp();
    };
    recorder.start(200);
    cxVoiceStatus('Recording on this device — maximum 30 seconds. Tap Stop to preview.');
    const stop = document.querySelector('[data-cx-voice-stop]'), start = document.querySelector('[data-cx-voice-start]');
    if (stop) stop.disabled = false;
    if (start) start.disabled = true;
    cxVoiceTimer = setTimeout(() => cxVoiceStop(), cxVoiceMaxMs);
  } catch (error) {
    if (stream) stream.getTracks().forEach(track => track.stop());
    if (token !== cxVoiceToken) return;
    cxVoiceDiscardActive();
    cxVoiceStatus('Microphone unavailable or permission denied. No audio recorded.');
  }
}
function cxVoiceStop() {
  if (cxVoiceRecorder?.state === 'recording') {
    try { cxVoiceRecorder.stop(); } catch {
      cxVoiceDiscardActive();
      cxVoiceStatus('Could not stop recording. Audio was discarded.');
    }
  }
}
function cxVoiceDelete() {
  const id = getState().chatUserId, url = cxVoiceDrafts.get(id);
  if (url) URL.revokeObjectURL(url);
  cxVoiceDrafts.delete(id);
  cxVoiceStatus('Local voice draft discarded.');
  renderApp();
}
function cxGroupView(state) {
  const users = state.users.filter(user => user.id !== state.currentUserId).slice(0, 30);
  return '<main class="cx-message-screen" aria-label="Group draft editor">' +
    '<header class="cx-messages-toolbar"><button data-cx-group-back type="button">← Messages</button><h1>New group draft</h1></header>' +
    '<p class="cx-message-warning">Local planning only. No group is created, no invitation or message is sent.</p>' +
    '<fieldset class="cx-group-people"><legend>Choose 2–20 sample people</legend>' +
    users.map(user => '<label><input type="checkbox" data-cx-group-member value="' + escapeHTML(user.id) + '" ' +
      (cxGroupDraft.members.includes(user.id) ? 'checked' : '') + '><span>@' + escapeHTML(user.username) + '</span></label>').join('') +
    '</fieldset><label class="cx-group-note-label">Group draft note<textarea data-cx-group-note maxlength="2000" placeholder="Plan a local group note…">' +
    escapeHTML(cxGroupDraft.note) + '</textarea></label>' +
    '<button data-cx-group-save class="cx-group-save" type="button">Save group draft locally</button>' +
    '<p data-cx-group-status role="status">' + (cxGroupDraft.saved ? 'Local group draft saved in this browser session — no delivery.' : 'Select at least two sample people.') + '</p></main>';
}
const cxPriorRenderMessages = renderMessages;
renderMessages = function(state) {
  const user = userById(state, state.chatUserId);
  if (!user && cxGroupDraft.open) return cxGroupView(state);
  if (!user) {
    return '<main class="cx-message-screen" aria-label="Messages">' +
      '<header class="cx-messages-toolbar"><h1>Messages</h1><button data-cx-group-new type="button">New group draft</button></header>' +
      '<p class="cx-message-warning">Local drafts only. Message delivery, calls and offline P2P are not connected.</p>' +
      '<div class="cx-chat-list">' + state.users.filter(item => item.id !== state.currentUserId).map(item =>
        '<button data-chat-user="' + escapeHTML(item.id) + '" class="cx-chat-row" type="button">' +
        '<img data-cx-dp data-cx-dp-label="Photo of @' + escapeHTML(item.username) + '" src="' + safeMediaUrl(item.avatar) + '" alt="" loading="lazy"><span><strong>@' +
        escapeHTML(item.username) + '</strong><small>Open local draft</small></span></button>').join('') + '</div></main>';
  }
  const voiceUrl = cxVoiceDrafts.get(user.id);
  return '<main class="cx-message-screen cx-chat-screen" aria-label="Draft chat with ' + escapeHTML(user.username) + '">' +
    '<header class="cx-messages-toolbar"><button id="messagesBack" type="button">← Back to Messages</button><h1>@' +
      escapeHTML(user.username) + '</h1></header>' +
    '<p class="cx-message-warning">This is a local draft. Nothing here is delivered or queued.</p>' +
    '<div class="cx-chat-draft"><label for="messageDraft">Message draft</label>' +
    '<textarea id="messageDraft" maxlength="4000" placeholder="Write a draft…">' + escapeHTML(state.messageDrafts?.[user.id] || '') + '</textarea></div>' +
    '<section class="cx-voice-panel" aria-label="Local voice draft"><h2>Voice note preview</h2>' +
    '<div class="cx-voice-actions"><button type="button" data-cx-voice-start>Record</button>' +
    '<button type="button" data-cx-voice-stop disabled>Stop</button>' +
    (voiceUrl ? '<button type="button" data-cx-voice-delete>Delete draft</button>' : '') + '</div>' +
    (voiceUrl ? '<audio data-cx-voice-preview controls src="' + voiceUrl + '"></audio>' : '') +
    '<p data-cx-voice-status role="status">' + escapeHTML(cxVoiceNotice || 'Recording requires microphone permission. Nothing is sent.') + '</p></section>' +
    '<div class="cx-call-actions"><button data-cx-unavailable="voice" type="button">Voice call</button>' +
    '<button data-cx-unavailable="video" type="button">Video call</button>' +
    '<button data-cx-unavailable="p2p" type="button">Offline nearby</button></div>' +
    '<p class="cx-message-warning">Calls and P2P require authenticated signaling, encryption and device testing; unavailable in this preview.</p></main>';
};

function closeAppDialog() {
  closeStoryViewer();
  document.querySelectorAll('dialog[data-app-dialog]').forEach(dialog => { dialog.close(); dialog.remove(); });
}
function appDialog(title, body, bind = () => {}, preserveParent = false, expandableSheet = false) {
  const opener = document.activeElement;
  // Only explicitly nested item actions keep the underlying media detail open.
  // Route changes still use closeAppDialog() to dismiss the whole modal stack.
  if (preserveParent) closeStoryViewer();
  else closeAppDialog();
  const dialog = document.createElement('dialog');
  dialog.dataset.appDialog = 'true';
  dialog.setAttribute('aria-label', title);
  dialog.className = expandableSheet ? 'app-dialog cx-social-sheet' : 'app-dialog';
  dialog.innerHTML = `<section><header class="flex items-center justify-between gap-4 mb-4"><h2 class="text-xl font-bold">${escapeHTML(title)}</h2><button data-close-dialog aria-label="Close dialog" class="rounded-lg border px-3 py-2">Close</button></header>${body}</section>`;
  dialog.addEventListener('close', () => { dialog.remove(); if (opener?.isConnected) opener.focus(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.querySelector('[data-close-dialog]').onclick = () => dialog.close();
  if (expandableSheet) {
    const header = dialog.querySelector('section > header');
    const expand = document.createElement('button');
    expand.type = 'button';
    expand.dataset.sheetExpand = 'true';
    expand.setAttribute('aria-expanded', 'false');
    expand.setAttribute('aria-label', 'Expand sheet to full screen');
    expand.textContent = 'Expand';
    expand.className = 'cx-sheet-expand';
    expand.addEventListener('click', () => {
      const full = dialog.classList.toggle('is-expanded');
      expand.textContent = full ? 'Collapse' : 'Expand';
      expand.setAttribute('aria-expanded', String(full));
      expand.setAttribute('aria-label', full ? 'Collapse sheet to partial screen' : 'Expand sheet to full screen');
    });
    header.insertBefore(expand, dialog.querySelector('[data-close-dialog]'));
  }
  bind(dialog);
  dialog.showModal();
  return dialog;
}
function localItemMedia(item) {
  const url = safeMediaUrl(item.source || item.image);
  const video = item.contentType?.startsWith('video/') || item.mediaType === 'video' || /\.(mp4|webm)(?:[?#]|$)/i.test(item.source || '');
  return video ? `<video src="${url}" controls playsinline class="w-full rounded-xl max-h-[60vh]" aria-label="Saved video"></video>` : `<img src="${url}" alt="Sample media" class="w-full rounded-xl max-h-[60vh] object-contain">`;
}
function openGridMedia(id) {
  const state = getState();
  const index = state.reels.findIndex(item => item.id === id);
  if (index >= 0) {
    // Explore/Profile and the Reel deck can rank/filter the same array differently.
    // Do not open the wrong Reel if it was hidden from the actual Reel deck.
    if (!previewRanked('reel', state.reels).some(reel => reel.id === id)) {
      return appDialog('Reel unavailable', '<p>This sample Reel is hidden by your current content preferences. Change the filter before opening it.</p>');
    }
    reelPendingOpenId = id;
    navigate('reels');
    return;
  }
  showLocalItem(id);
}
function showLocalItem(id) {
  const state = getState();
  const item = [...state.posts, ...state.reels].find(item => item.id === id);
  if (!item) return;
  appDialog('Sample post', `${localItemMedia(item)}<p class="mt-3">${formatText(item.caption)}</p><p class="text-xs text-slate-500 mt-2">Local sample · ${item.comments.length} comments</p>`);
}
function closeStoryViewer() {
  if(storyViewerTimer){clearInterval(storyViewerTimer);storyViewerTimer=null;}
  const dialog=storyViewerDialog;
  storyViewerDialog=null;
  storyViewerStories=[];
  storyViewerStartX=null;storyViewerStartY=null;storyViewerPointerId=null;storyViewerHold=false;storyViewerSwipeUntil=0;storyViewerMultiPointer=false;
  if(storyMotionController){try{storyMotionController.destroy();}catch(_){ }storyMotionController=null;}
  if(dialog){if(dialog.open)dialog.close();dialog.remove();}
}
function storyViewerHTML() {
  const story=storyViewerStories[storyViewerIndex];if(!story)return '';
  const state=getState(),user=userById(state,story.userId);
  const name=escapeHTML(user?.username||'Sample user'),avatar=safeMediaUrl(user?.avatar||'');
  const own=story.userId===state.currentUserId;
  const status=storyViewerStatus?`<p class="sv-notice" role="status">${escapeHTML(storyViewerStatus)}</p>`:'';
  const draft=storyViewerDrafts[story.id]||'';
  return `<div class="sv-shell">
    <div class="sv-progress" aria-label="Story ${storyViewerIndex+1} of ${storyViewerStories.length}">${storyViewerStories.map((item,i)=>`<div class="sv-track"><div data-sv-progress="${i}" style="width:${i<storyViewerIndex?'100':i>storyViewerIndex?'0':Math.min(100,storyViewerElapsed/storyViewerDuration*100)}%"></div></div>`).join('')}</div>
    <header class="sv-head"><img src="${avatar}" alt=""><strong>${name}</strong><small>Sample · ${storyViewerIndex+1}/${storyViewerStories.length}</small><button data-sv="pause" aria-label="${storyViewerPaused?'Resume':'Pause'} story"><i data-lucide="${storyViewerPaused?'play':'pause'}">${storyViewerPaused?'▶':'Ⅱ'}</i></button><button data-sv="motion" aria-label="Story motion settings"><i data-lucide="sliders-horizontal">⚙</i></button><button data-sv="close" aria-label="Close story viewer"><i data-lucide="x">×</i></button></header>
    <div class="sv-photo" data-sv-stage tabindex="0" role="button" aria-label="${name}'s sample story; tap sides to navigate, center to pause"><img src="${safeMediaUrl(story.image)}" alt="Sample story by ${name}" draggable="false"></div>
    <button class="sv-prev" data-sv="previous" aria-label="Previous story" ${storyViewerIndex===0?'disabled':''}><i data-lucide="chevron-left">‹</i></button>
    <button class="sv-next" data-sv="next" aria-label="Next story"><i data-lucide="chevron-right">›</i></button>
    <footer class="sv-footer">${own?'<p class="sv-own">Your sample story · Viewer insights are not connected.</p>':`<div class="sv-reactions" aria-label="Preview reaction options">${['❤️','😂','🔥','😍','👏'].map(emoji=>`<button data-sv="reaction" data-sv-emoji="${emoji}" aria-label="Preview ${emoji} reaction">${emoji}</button>`).join('')}</div><form data-sv-reply-form><input data-sv-reply maxlength="200" value="${escapeHTML(draft)}" placeholder="Draft a reply (not sent)" aria-label="Story reply draft"><button type="submit" aria-label="Preview reply">Preview</button></form>`}
    <p class="sv-local-note">Story preview only · Nothing is sent or published.</p>${status}</footer>
  </div>`;
}
function storyViewerProgress() {
  if(!storyViewerDialog)return;
  storyViewerDialog.querySelectorAll('[data-sv-progress]').forEach((bar,i)=>{
    bar.style.width=(i<storyViewerIndex?100:i>storyViewerIndex?0:Math.min(100,storyViewerElapsed/storyViewerDuration*100))+'%';
  });
}
function storyViewerPaint() {
  if(!storyViewerDialog)return;
  // Restoring focus after replacing the viewer keeps hardware keyboards,
  // switch controls and screen reader navigation on the chosen action.
  const active = document.activeElement;
  const inside = !!storyViewerDialog.contains?.(active);
  const action = inside && active?.getAttribute?.('data-sv');
  const onStage = inside && !!active?.matches?.('[data-sv-stage]');
  storyViewerDialog.innerHTML=storyViewerHTML();
  try{window.lucide?.createIcons?.();}catch{}
  const target = action ? [...storyViewerDialog.querySelectorAll('[data-sv]')].find(node => node.dataset.sv === action) :
    onStage ? storyViewerDialog.querySelector('[data-sv-stage]') : null;
  // Do not focus a disabled previous button when the first Story is active.
  if (target && !target.disabled) try { target.focus({preventScroll:true}); } catch { target.focus(); }
  storyMotionAmbient();
}
function storyViewerMove(delta) {
  const index=storyViewerIndex+delta;
  if(index>=storyViewerStories.length)return closeStoryViewer();
  storyViewerIndex=Math.max(0,index);
  storyViewerElapsed=0;storyViewerLastTick=Date.now();storyViewerStatus='';storyViewerPaused=!!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  storyViewerPaint();
}
function storyViewerTick() {
  if(!storyViewerDialog)return;
  const now=Date.now(),elapsed=Math.min(250,Math.max(0,now-storyViewerLastTick));storyViewerLastTick=now;
  if(storyViewerPaused||storyViewerHold||document.hidden)return;
  storyViewerElapsed+=elapsed;
  if(storyViewerElapsed>=storyViewerDuration)return storyViewerMove(1);
  storyViewerProgress();
}
function storyViewerHandleClick(event) {
  const button=event.target.closest('[data-sv]');
  if(button){
    const action=button.dataset.sv;
    if(action==='close')return closeStoryViewer();
    if(action==='previous')return storyViewerMove(-1);
    if(action==='next')return storyViewerMove(1);
    if(action==='pause'){storyViewerPaused=!storyViewerPaused;return storyViewerPaint();}
    if(action==='motion')return storyMotionOpenSettings();
    if(action==='reaction'){
      storyViewerStatus=`${button.dataset.svEmoji} reaction preview only — not delivered.`;
      storyViewerPaused=true;return storyViewerPaint();
    }
  }
  const stage=event.target.closest('[data-sv-stage]');
  if(!stage||Date.now()<storyViewerSwipeUntil)return;
  const rect=stage.getBoundingClientRect(),relative=(event.clientX-rect.left)/rect.width;
  if(relative<.32)return storyViewerMove(-1);
  if(relative>.68)return storyViewerMove(1);
  storyViewerPaused=!storyViewerPaused;storyViewerPaint();
}
function openSampleStory(id) {
  const state=getState();
  const stories=state.stories.filter(story=>story.expiresAt>Date.now()&&(safeMediaUrl(story.image)||safeMediaUrl(story.video)));
  const index=stories.findIndex(story=>story.id===id);
  if(index<0)return;
  // Capture the avatar opener BEFORE focus moves inside the viewer — this is
  // the source of the shared-element opening transition.
  const storyMotionOpener=(storyMotionLastOpener && storyMotionLastOpener.isConnected !== false ? storyMotionLastOpener : null)
    || (document.activeElement && document.activeElement.closest ? document.activeElement.closest('[data-open-story]') : null);
  closeAppDialog();
  storyViewerStories=stories;storyViewerIndex=index;storyViewerElapsed=0;storyViewerLastTick=Date.now();storyViewerPaused=!!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;storyViewerHold=false;storyViewerStartX=null;storyViewerStartY=null;storyViewerPointerId=null;storyViewerSwipeUntil=0;storyViewerMultiPointer=false;storyViewerStatus='';storyViewerDrafts={};
  const dialog=document.createElement('dialog'),opener=document.activeElement;
  dialog.className='story-viewer';dialog.setAttribute('aria-label','Crush.X Story viewer');
  dialog.addEventListener('close',()=>{if(storyViewerDialog===dialog)closeStoryViewer();if(opener?.isConnected)opener.focus();});
  dialog.addEventListener('click',storyViewerHandleClick);
  dialog.addEventListener('keydown',event=>{
    if(event.target?.closest?.('input,textarea,button,a,select') || event.target?.matches?.('input,textarea,button,a,select'))return;
    if(event.key==='ArrowRight'){event.preventDefault();storyViewerMove(1);}
    if(event.key==='ArrowLeft'){event.preventDefault();storyViewerMove(-1);}
    if(event.key===' ' || (event.key==='Enter' && event.target?.matches?.('[data-sv-stage]'))){event.preventDefault();storyViewerPaused=!storyViewerPaused;storyViewerPaint();}
  });
  dialog.addEventListener('input',event=>{if(event.target.matches('[data-sv-reply]'))storyViewerDrafts[stories[storyViewerIndex].id]=event.target.value.slice(0,200);});
  dialog.addEventListener('focusin',event=>{if(event.target.matches('[data-sv-reply]')){storyViewerPaused=true;dialog.querySelector('[data-sv="pause"]')?.setAttribute('aria-label','Resume story');}});
  dialog.addEventListener('submit',event=>{
    if(!event.target.matches('[data-sv-reply-form]'))return;
    event.preventDefault();
    const value=(storyViewerDrafts[stories[storyViewerIndex].id]||'').trim();
    storyViewerStatus=value?'Reply preview saved in this viewer only — no message sent.':'Write a reply draft first.';
    storyViewerPaused=true;storyViewerPaint();
  });
  // Own the initial pointer; second fingers and vertical scrolls must not skip Stories.
  dialog.addEventListener('pointerdown',event=>{
    const track=event.target.closest?.('[data-sv-progress]');
    if(track){
      if(Number(track.dataset.svProgress)===storyViewerIndex){
        const rect=track.getBoundingClientRect();
        const scrub=e2=>{
          const ratio=Math.max(0,Math.min(1,(e2.clientX-rect.left)/(rect.width||1)));
          storyViewerElapsed=storyViewerDuration*ratio;
          storyViewerLastTick=Date.now();
          storyViewerProgress();
        };
        scrub(event);
        const stop=()=>{dialog.removeEventListener('pointermove',scrub);storyViewerLastTick=Date.now();};
        dialog.addEventListener('pointermove',scrub);
        dialog.addEventListener('pointerup',stop,{once:true});
        dialog.addEventListener('pointercancel',stop,{once:true});
      }
      return;
    }
    const stage=event.target.closest('[data-sv-stage]');
    if(!stage)return;
    if(storyMotionController && storyViewerPointerId!==null && event.pointerId!==storyViewerPointerId){
      storyMotionController.addPointer(event.pointerId,event.clientX,event.clientY);
    }
    // Own exactly one pointer. A second finger (or a non-primary pointer)
    // cancels the gesture rather than letting either finger finish a swipe.
    if(event.isPrimary===false || storyViewerPointerId!==null){storyViewerMultiPointer=true;return;}
    storyViewerPointerId=event.pointerId;
    storyViewerStartX=event.clientX;storyViewerStartY=event.clientY;
    storyViewerMultiPointer=false;
    storyViewerHold=true;
    try{stage.setPointerCapture?.(event.pointerId);}catch{}
    if(storyMotionController){
      storyMotionController.beginGesture({pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY,time:Date.now()});
    }
  });
  dialog.addEventListener('pointermove',event=>{
    if(!storyMotionController || storyViewerPointerId===null)return;
    storyMotionController.moveGesture({pointerId:event.pointerId,clientX:event.clientX,clientY:event.clientY,time:Date.now()});
  });
  dialog.addEventListener('pointerup',event=>{
    if(storyMotionController && storyViewerPointerId!==null && event.pointerId!==storyViewerPointerId){
      storyMotionController.removePointer(event.pointerId);
    }
    if(storyViewerPointerId!==event.pointerId || storyViewerStartX===null)return;
    const dx=event.clientX-storyViewerStartX;
    const dy=Number.isFinite(event.clientY)&&Number.isFinite(storyViewerStartY)?event.clientY-storyViewerStartY:0;
    const blocked=storyViewerMultiPointer;
    storyViewerStartX=null;storyViewerStartY=null;storyViewerPointerId=null;
    storyViewerHold=false;storyViewerLastTick=Date.now();
    if(blocked){storyViewerMultiPointer=false;}
    else if(Math.abs(dx)>55 && Math.abs(dx)>Math.abs(dy)*1.2){
      storyViewerSwipeUntil=Date.now()+250;
      storyMotionRelease(event.pointerId,event.clientX,event.clientY,false,dx,dy);
    }else if(Math.abs(dy)>24){
      // Suppress synthetic tap navigation after a vertical drag.
      storyViewerSwipeUntil=Date.now()+250;
      storyMotionRelease(event.pointerId,event.clientX,event.clientY,false,dx,dy);
    }else{
      storyMotionRelease(event.pointerId,event.clientX,event.clientY,false,dx,dy);
    }
    if(blocked)storyMotionRelease(event.pointerId,event.clientX,event.clientY,true,dx,dy);
  });
  dialog.addEventListener('pointercancel',event=>{
    if(storyViewerPointerId!==event.pointerId)return;
    storyViewerHold=false;storyViewerStartX=null;storyViewerStartY=null;storyViewerPointerId=null;
    storyViewerMultiPointer=false;
    storyViewerLastTick=Date.now();
    // A canceled pointer may generate a synthetic click on touchscreens.
    storyViewerSwipeUntil=Date.now()+250;
    if(storyMotionController)storyMotionController.cancelGesture('pointer-cancel');
  });
  document.body.append(dialog);storyViewerDialog=dialog;
  storyViewerPaint();dialog.showModal();
  storyMotionAttach(dialog);
  try {
    if (storyMotionController && storyMotionSettings().style !== 'classic' && !storyMotionReduced()) {
      storyMotionController.openShared({ source: storyMotionOpener, target: dialog });
    }
  } catch (_) { /* opening fallback is inside the engine */ }
  storyViewerTimer=setInterval(storyViewerTick,80);
}
renderHome = function(state) {
  const posts = state.posts.filter(post => appFeedFilter !== 'following' || post.userId === state.currentUserId || userById(state, post.userId)?.following);
  return originalHome({...state, posts}, appFeedFilter);
};
// Shared Explore/Profile tile metadata. A cover can be a generated server image.
function cxGridTileAttributes(item, kind) {
  const inferredKind = kind || (getState().reels.some(reel => reel.id === item.id) ? 'reel' : 'post');
  const rawCover = item.thumbnail || item.poster || item.cover || (item.mediaType === 'video' ? item.image : '') || '';
  const cover = /\.(mp4|webm|mov)(?:[?#]|$)/i.test(rawCover) ? '' : safeMediaUrl(rawCover);
  const views = item.views !== null && item.views !== undefined && Number.isFinite(Number(item.views)) && Number(item.views) >= 0
    ? Math.floor(Number(item.views)) : null;
  return ' data-cx-item-kind="' + escapeHTML(inferredKind) + '"' +
    (cover ? ' data-cx-thumbnail="' + escapeHTML(cover) + '"' : '') +
    (views === null ? '' : ' data-cx-views="' + String(views) + '"');
}
function cxGridVideoMarkup(item, source) {
  const rawCover = item.thumbnail || item.poster || item.cover || item.image || '';
  const cover = /\.(mp4|webm|mov)(?:[?#]|$)/i.test(rawCover) ? '' : safeMediaUrl(rawCover);
  return '<video src="' + source + '"' + (cover && cover !== source ? ' poster="' + escapeHTML(cover) + '"' : '') +
    ' muted playsinline preload="metadata" aria-hidden="true" tabindex="-1"></video>';
}
renderDiscover = function(state) {
  const query=state.searchQuery.trim().toLowerCase();
  const categories=[['all','All'],['people','People'],['posts','Posts'],['reels','Reels'],['tags','Tags']];
  const users=state.users.filter(user=>`${user.username} ${user.fullName} ${user.info}`.toLowerCase().includes(query));
  // Existing Explore keeps its creator/categories UI, but receives the same
  // session-scoped Not Interested and interest order as Home/Reels.
  const allMedia=[...previewRanked('post',state.posts).map(item=>({...item,kind:'post'})),...previewRanked('reel',state.reels).map(item=>({...item,kind:'reel'}))];
  const recommended=allMedia.filter(item=>['reel_1','post_1','post_2'].includes(item.id) &&
    (!query || String(item.caption||'').toLowerCase().includes(query))).slice(0,8);
  const media=allMedia.filter(item=>(appExploreFilter==='all'||appExploreFilter==='posts'&&item.kind==='post'||appExploreFilter==='reels'&&item.kind==='reel')&&`${item.caption} ${userById(state,item.userId)?.username||''}`.toLowerCase().includes(query));
  const tags=[...new Set(allMedia.flatMap(item=>item.caption.match(/#[\p{L}\p{N}_]{2,40}/gu)||[]).map(tag=>tag.slice(1)))].slice(0,30);
  const visibleTags=tags.filter(tag=>!query||tag.toLowerCase().includes(query.replace(/^#/,'')));
  const showPeople=appExploreFilter==='all'||appExploreFilter==='people',showMedia=['all','posts','reels'].includes(appExploreFilter),showTags=appExploreFilter==='all'||appExploreFilter==='tags';
  return `<main class="explore-screen" aria-label="Discover sample content">
    <header class="explore-heading"><h1>Explore</h1><p>Discover sample creators and media on Crush.X</p></header>
    <label class="explore-search"><i data-lucide="search" aria-hidden="true">⌕</i><input id="searchInput" value="${escapeHTML(state.searchQuery)}" maxlength="200" placeholder="Search people, posts, hashtags…" aria-label="Search local sample content"></label>
    <nav class="explore-filters" aria-label="Explore filters">${categories.map(([id,label])=>`<button data-explore-filter="${id}" aria-pressed="${appExploreFilter===id}">${label}</button>`).join('')}</nav>
    ${showTags?`<section class="explore-tags" aria-label="Sample hashtags"><h2>Hashtags</h2><div>${visibleTags.map(tag=>`<button data-explore-tag="${escapeHTML(tag)}">#${escapeHTML(tag)}</button>`).join('')||'<p>No matching hashtags in sample captions.</p>'}</div></section>`:''}
    ${showPeople?`<section class="explore-people" aria-label="People"><h2>People</h2>${users.length?users.slice(0,appExploreFilter==='all'?5:30).map(user=>`<article><img data-cx-dp data-cx-dp-label="Photo of @${escapeHTML(user.username)}" src="${safeMediaUrl(user.avatar)}" alt=""><div><button class="cx-creator-link" data-profile-user="${escapeHTML(user.id)}" aria-label="Open ${escapeHTML(user.username)} sample profile">@${escapeHTML(user.username)}</button><small>${escapeHTML(user.fullName)}</small></div>${user.id===state.currentUserId?'<span>Sample persona</span>':`<button data-follow-user="${escapeHTML(user.id)}" aria-pressed="${user.following}">${user.following?'Following':'Follow'}</button>`}</article>`).join(''):'<p>No matching sample people.</p>'}</section>`:''}
    ${showMedia?`<section class="explore-media" aria-label="Explore media"><h2>${appExploreFilter==='reels'?'Reels':appExploreFilter==='posts'?'Posts':'Media'}</h2><div class="explore-grid">${media.map(item=>{
      const src=safeMediaUrl(item.source||item.image),video=item.mediaType==='video'||item.contentType?.startsWith('video/')||/\.(mp4|webm)(?:[?#]|$)/i.test(item.source||'');
      return `<button data-open-local-item="${escapeHTML(item.id)}"${cxGridTileAttributes(item, item.kind)} aria-label="Open sample ${item.kind}">${video?cxGridVideoMarkup(item, src):`<img src="${src}" alt="Sample ${item.kind} thumbnail">`}<span>${item.kind==='reel'?'Reel':'Post'}</span></button>`;
    }).join('')}</div>${media.length?'':'<p>No matching sample media.</p>'}</section>`:''}
    <section class="explore-content-preview" aria-label="Recommended sample content">
      <h2>For you · sample content</h2>
      <p>Optional AURA-X interests control local preview ordering only.</p>
      <div class="explore-grid">${recommended.map(item=>`<button type="button" data-content-open="${escapeHTML(item.id)}" data-content-kind="${item.kind}" aria-label="Open recommended sample ${item.kind}">${escapeHTML(String(item.caption||'Sample media').slice(0,110))}</button>`).join('')||'<p>No matching sample recommendations.</p>'}</div>
    </section>
    <p class="explore-disclaimer">Local examples only · Live trends, search ranking and hashtags are not connected.</p>
  </main>`;
};
function openSampleActivity() {
  const state = getState();
  const liked = [...state.posts, ...state.reels].filter(item => item.liked).length;
  const saved = [...state.posts, ...state.reels].filter(item => item.saved).length;
  const followed = state.users.filter(user => user.following).length;
  appDialog('Activity', `<p class="text-sm text-slate-500">This is your local activity preview. Live notifications are not connected.</p><div class="mt-4 space-y-3"><p>❤️ Liked posts and reels: <strong>${liked}</strong></p><p>🔖 Saved posts and reels: <strong>${saved}</strong></p><p>👥 Following sample profiles: <strong>${followed}</strong></p></div><button data-activity-saved class="mt-5 w-full rounded-xl gradient-main p-3 font-bold text-white">View saved posts</button>`, dialog => {
    dialog.querySelector('[data-activity-saved]').onclick = () => { dialog.close(); appProfileFilter = 'saved'; navigate('profile'); };
  });
}
function openSamplePostOptions(postId) {
  const state = getState();
  const post = state.posts.find(item => item.id === postId);
  if (!post) return;
  const author = userById(state, post.userId);
  appDialog('Post options', `<p class="text-sm text-slate-500">Sample content · Actions stay in this browser.</p><div class="mt-4 grid gap-3"><button data-option-save class="rounded-xl border p-3 text-left">${post.saved ? 'Remove from saved' : 'Save post'}</button>${author && author.id !== state.currentUserId ? `<button data-option-follow class="rounded-xl border p-3 text-left">${author.following ? 'Unfollow' : 'Follow'} ${escapeHTML(author.username)}</button>` : ''}<button data-option-share class="rounded-xl border p-3 text-left">Share media link</button></div>`, dialog => {
    dialog.querySelector('[data-option-save]').onclick = () => { dialog.close(); const s=getState(), p=s.posts.find(item=>item.id===postId); if(p){p.saved=!p.saved;saveState(s);renderApp();} };
    const follow = dialog.querySelector('[data-option-follow]');
    if (follow) follow.onclick = () => { dialog.close(); const s=getState(), u=s.users.find(item=>item.id===post.userId); if(u){u.following=!u.following;u.followers=Math.max(0,Number(u.followers)+(u.following?1:-1));saveState(s);renderApp();} };
    dialog.querySelector('[data-option-share]').onclick = () => { dialog.close(); [...document.querySelectorAll('[data-share]')].find(button=>button.dataset.share===postId)?.click(); };
  });
}
renderProfile = function(state) {
  const me = currentUser(state);
  if (appProfileUserId && appProfileUserId !== me.id) {
    const user = userById(state, appProfileUserId);
    if (!user) return '<main><p>Sample profile unavailable.</p></main>';
    const posts = state.posts.filter(item => item.userId === user.id);
    const reels = state.reels.filter(item => item.userId === user.id);
    const activeStories = state.stories.filter(item => item.userId === user.id && item.expiresAt > Date.now());
    const grid = [...posts, ...reels].map(item => {
      const url = safeMediaUrl(item.source || item.image);
      const video = item.mediaType === 'video' || item.contentType?.startsWith('video/') || /\.(mp4|webm)(?:[?#]|$)/i.test(item.source || '');
      return `<button data-open-local-item="${escapeHTML(item.id)}"${cxGridTileAttributes(item, reels.some(reel=>reel.id===item.id)?'reel':'post')} aria-label="Open sample media">${video ? cxGridVideoMarkup(item, url) : `<img src="${url}" alt="Sample post thumbnail" loading="lazy">`}</button>`;
    }).join('');
    return `<main class="cx-public-profile" aria-label="Profile of ${escapeHTML(user.username)}">
      <header class="cx-profile-toolbar"><button type="button" data-profile-back aria-label="Back to previous screen">← Back</button><h1>@${escapeHTML(user.username)}</h1></header>
      <section class="cx-public-overview">
        <img data-cx-dp data-cx-dp-label="Photo of @${escapeHTML(user.username)}" class="cx-public-avatar" src="${safeMediaUrl(user.avatar)}" alt="" loading="lazy">
        <div class="cx-public-info">
          <h2>${escapeHTML(user.fullName)}</h2>
          <p>@${escapeHTML(user.username)}</p>
          <div class="cx-public-stats"><span><b>${posts.length + reels.length}</b> Posts/Reels</span><span><b>${Number(user.followers || 0).toLocaleString()}</b> Sample followers</span></div>
          <button data-follow-user="${escapeHTML(user.id)}" aria-pressed="${!!user.following}" class="cx-public-follow">${user.following ? 'Following' : 'Follow'}</button>
        </div>
      </section>
      <p class="cx-public-bio">${escapeHTML(user.info || 'No sample bio yet.')}</p>
      ${activeStories.length ? `<section class="cx-public-stories" aria-label="Active stories"><h2>Stories</h2><div>${activeStories.map(story => `<button data-open-story="${escapeHTML(story.id)}" aria-label="View sample story"><img src="${safeMediaUrl(user.avatar)}" alt=""><span>Story</span></button>`).join('')}</div></section>` : ''}
      <section data-crushx-highlights-slot aria-label="Highlights"></section>
      <section class="cx-public-posts" aria-label="Sample creator posts"><h2>Posts and reels</h2><div class="app-media-grid">${grid}</div>${grid ? '' : '<p>No sample media yet.</p>'}</section>
      <p class="explore-disclaimer">Browser-local profile preview, not a verified live account.</p>
    </main>`;
  }
  const own = state.posts.filter(post => post.userId === me.id);
  const saved = [...state.posts, ...state.reels].filter(post => post.saved);
  const reposts = state.reels.filter(reel => reel.reposted === true);
  let html = originalProfile(state).replace('<div class="font-black">416</div>', `<div class="font-black">${state.users.filter(user => user.following).length}</div>`).replace(`<div class="font-black">${state.posts.length}</div>`, `<div class="font-black">${own.length}</div>`);
  html = html.replace('Soft sunsets, coffee, and city lights ✨', escapeHTML(me.info));
  const items = appProfileFilter === 'saved' ? saved : appProfileFilter === 'reposts' ? reposts : own;
  return html.replace('</section>', `<div class="mt-5 flex flex-wrap gap-3"><button data-edit-sample class="border rounded-lg px-4 py-2">Edit sample profile</button><button data-avatar-studio class="border rounded-lg px-4 py-2">Avatar Studio</button><canvas data-cx-avatar-pic data-cx-avatar-pic-id="${escapeHTML(me.id)}" width="96" height="96" class="hidden h-16 w-16 rounded-full ring-4 ring-pink-200" aria-label="Your saved 3D avatar" role="img"></canvas></div><section data-crushx-highlights-slot aria-label="Highlights"></section><div class="mt-4 flex flex-wrap gap-3"><button data-profile-filter="posts" aria-pressed="${appProfileFilter === 'posts'}" class="border rounded-lg px-4 py-2">Posts · ${own.length}</button><button data-profile-filter="saved" aria-pressed="${appProfileFilter === 'saved'}" class="border rounded-lg px-4 py-2">Saved · ${saved.length}</button><button data-profile-filter="reposts" aria-pressed="${appProfileFilter === 'reposts'}" class="border rounded-lg px-4 py-2">Reposts · ${reposts.length}</button></div><div class="app-media-grid">${items.map(item => `<button data-open-local-item="${escapeHTML(item.id)}"${cxGridTileAttributes(item, state.reels.some(reel=>reel.id===item.id)?'reel':'post')} aria-label="Open ${appProfileFilter === 'reposts' ? 'reposted reel' : appProfileFilter === 'saved' ? 'saved item' : 'sample post'}">${item.contentType?.startsWith('video/') || item.mediaType === 'video' ? cxGridVideoMarkup(item, safeMediaUrl(item.source)) : `<img src="${safeMediaUrl(item.image || item.source)}" alt="Sample post thumbnail">`}</button>`).join('')}</div>${items.length ? '' : `<p class="mt-5 text-sm text-slate-500">${appProfileFilter === 'reposts' ? 'No reposts yet. Use Repost on a sample Reel.' : 'Nothing saved yet. Use the bookmark on a post or reel.'}</p>`}</section>`);
};
renderReels = function(state) {
  const reels=previewRanked('reel',state.reels);
  if(!reels.length)return '<main class="glass rounded-[2rem] p-5">No reels here. Reset hidden sample content in AURA-X.</main>';
  const glyph=(name,fallback)=>`<i data-lucide="${name}" aria-hidden="true">${fallback}</i>`;
  return `<main class="reels-deck" aria-label="Reels, swipe vertically to change" tabindex="0">${reels.map((reel,i)=>{
    const creator=userById(state,reel.userId)||currentUser(state);
    const src=safeMediaUrl(reel.source),id=escapeHTML(reel.id);
    const video=reel.mediaType==='video'||reel.contentType?.startsWith('video/')||/\.(mp4|webm|mov)(?:[?#]|$)/i.test(reel.source);
    const comments=Array.isArray(reel.comments)?reel.comments:[];
    return `<section class="reel-slide" data-reel-slide="${id}" data-content-card="${id}" aria-label="Reel ${i+1} of ${reels.length}">
      <div class="reel-visual" data-reel-visual="${id}">${video?`<video data-rq-source="${src}" data-reel-video="${id}" data-cx-content-video="${id}" data-content-kind="reel" muted loop playsinline preload="none" aria-label="Reel video"></video>`:`<img src="${src}" alt="Sample image reel by ${escapeHTML(creator.username)}"><span class="reel-image-note">Sample photo reel</span>`}</div>
      <div class="rq-feedback"><p data-rq-status role="status" aria-live="polite" hidden></p><button type="button" data-rq-action hidden></button></div>
      <button type="button" class="rq-create" data-story-create aria-label="Create story">${glyph('plus','+')}</button>
      <div class="reel-rail" aria-label="Reel actions">
        <button data-like="${id}" aria-pressed="${!!reel.liked}" aria-label="${reel.liked?'Unlike':'Like'} reel">${glyph('heart','♡')}<span>${Number(reel.likes).toLocaleString()}</span></button>
        <button data-rq-comments="${id}" aria-label="Open comments">${glyph('message-circle','▢')}<span>${comments.length}</span></button>
        <button data-share="${id}" aria-label="Share media link">${glyph('send','↗')}<span>${Number.isFinite(reel.shares)?Number(reel.shares).toLocaleString():'Share'}</span></button>
        <button type="button" class="reel-repost-action" data-repost="${id}" aria-pressed="${!!reel.reposted}" aria-label="${reel.reposted ? 'Remove local repost' : 'Repost locally'}">${glyph('repeat-2','⟳')}<span>${reel.reposted ? 'Reposted' : 'Repost'}</span></button>
        <button data-save="${id}" aria-pressed="${!!reel.saved}" aria-label="${reel.saved?'Unsave':'Save'} reel">${glyph('bookmark','♧')}<span>${reel.saved?'Saved':'Save'}</span></button>
        <button data-reel-speed="${id}" aria-label="Change playback speed">${glyph('gauge','◷')}<span>1×</span></button>
        <button data-reel-mute="${id}" aria-label="${reelAudioEnabled?'Mute':'Unmute'} reel">${glyph(reelAudioEnabled?'volume-2':'volume-x','♩')}<span>${reelAudioEnabled?'Mute':'Sound'}</span></button>
      </div>
      <div class="reel-repost-toast" data-repost-feedback="${id}" role="status" aria-live="polite" hidden></div>
      ${video?`<input class="reel-progress" data-reel-progress="${id}" aria-label="Reel playback position" type="range" min="0" max="1000" value="0" step="1" disabled>`:''}
      <div class="reel-details"><div class="reel-creator"><img data-cx-dp data-cx-dp-label="Photo of @${escapeHTML(creator.username)}" src="${safeMediaUrl(creator.avatar)}" alt=""><button data-profile-user="${escapeHTML(creator.id)}" aria-label="Open ${escapeHTML(creator.username)} sample profile">@${escapeHTML(creator.username)}</button>${creator.id!==state.currentUserId?`<button data-follow-user="${escapeHTML(creator.id)}" aria-pressed="${creator.following}">${creator.following?'Following':'Follow'}</button>`:''}</div>
      <p class="reel-caption">${formatText(reel.caption)}</p>
      <button data-reel-audio="${id}" class="reel-audio" aria-label="Audio details">${glyph('music-2','♫')} ${escapeHTML([reel.artist,reel.song].filter(Boolean).join(' · ')||'Original Audio')}</button>
      ${reel.id==='reel_1'?`<div class="reel-content-controls"><button type="button" data-content-why="${id}" data-content-kind="reel">Why this Reel?</button><button type="button" data-content-hide="${id}" data-content-kind="reel">Not interested</button></div>`:''}<details class="rq-extra"><summary>More options</summary><div class="reel-extra"><button data-reel-template="${id}">${glyph('layout-template','▦')} Template</button><button data-reel-caption="${id}" aria-pressed="false">${glyph('captions','CC')} Caption</button></div><p class="reel-sample-note">Local sample preview · No live view or share counts</p></details></div>
    </section>`;
  }).join('')}</main>`;
};
// Browser sample: local-only repost state, not a real publication or notification.
function toggleLocalRepost(id) {
  const state = getState(), reel = state.reels.find(item => item.id === id);
  if (!reel) return null;
  reel.reposted = !reel.reposted;
  saveState(state);
  return reel.reposted;
}
function openReelComments(id) {
  const initial=getState(), owner=initial.currentUserId;
  const reel=initial.reels.find(item=>item.id===id);if(!reel)return;
  const draw=comments=>comments.slice(-100).map(comment=>`<article><strong>@${escapeHTML(comment.user)}</strong><p>${escapeHTML(comment.text)}</p></article>`).join('')||'<p>No local comments yet.</p>';
  const dialog=appDialog('Comments',`<div class="rq-comments-list" data-rq-list>${draw(Array.isArray(reel.comments)?reel.comments:[])}</div>
    <form class="rq-comment-form" data-rq-comment-form><label class="sr-only" for="rq-comment-text">Add a comment</label><input id="rq-comment-text" maxlength="2000" placeholder="Add a comment…" autocomplete="off"><button type="submit">Post</button></form>
    <p class="rq-comment-status" data-rq-comment-status role="status">Comments are stored locally in this preview.</p>`, dialog=>{
      const input=dialog.querySelector('input');input.value=reelCommentDrafts.get(id)||'';
      input.addEventListener('input',()=>{if(getState().currentUserId===owner)reelCommentDrafts.set(id,input.value.slice(0,2000));});
      dialog.querySelector('form').addEventListener('submit',event=>{
        event.preventDefault(); const state=getState(), text=input.value.trim();
        if(state.currentUserId!==owner||!text)return;
        const item=state.reels.find(r=>r.id===id);if(!item)return;
        if(!Array.isArray(item.comments))item.comments=[];
        item.comments.push({user:currentUser(state).username,text:text.slice(0,2000)});
        saveState(state);reelCommentDrafts.delete(id);input.value='';
        dialog.querySelector('[data-rq-list]').innerHTML=draw(item.comments);
        dialog.querySelector('[data-rq-comment-status]').textContent='Comment saved locally.';
        document.querySelectorAll('[data-rq-comments]').forEach(button=>{if(button.dataset.rqComments===id){const label=button.querySelector('span');if(label)label.textContent=String(item.comments.length);}});
      });
    });
  dialog.classList.add('rq-comments-dialog');
  const viewport=window.visualViewport;
  const resize=()=>dialog.style.setProperty('--rq-keyboard-offset',Math.max(0,window.innerHeight-(viewport?.height||window.innerHeight)-(viewport?.offsetTop||0))+'px');
  viewport?.addEventListener('resize',resize);viewport?.addEventListener('scroll',resize);resize();
  dialog.addEventListener('close',()=>{viewport?.removeEventListener('resize',resize);viewport?.removeEventListener('scroll',resize);},{once:true});
}
function bindReelControls() {
  reelQuality?.dispose(); reelQuality=null;
  const deck=document.querySelector('.reels-deck');
  if(!deck)return;
  const applyReelSound = () => {
    // Inactive videos stay muted; the playback owner applies sound on activation.
    const id=reelQuality?.snapshot().id;
    deck.querySelectorAll('[data-reel-video]').forEach(video=>{ video.muted=video.dataset.reelVideo!==id || !reelAudioEnabled; });
    deck.querySelectorAll('[data-reel-mute]').forEach(button=>{
      button.setAttribute('aria-label',reelAudioEnabled?'Mute reel':'Unmute reel');
      const label=button.querySelector('span');if(label)label.textContent=reelAudioEnabled?'Mute':'Sound';
    });
  };
  reelQuality=window.CrushXReelsQuality.mount(deck,{
    initial:reelRenderInitial,
    soundEnabled:()=>reelAudioEnabled,
    onMutedFallback:()=>{reelAudioEnabled=false;applyReelSound();},
    onSelect:id=>{reelReturnId=id;}
  });
  applyReelSound();
  deck.querySelectorAll('[data-rq-comments]').forEach(button=>button.addEventListener('click',()=>openReelComments(button.dataset.rqComments)));
  document.querySelectorAll('[data-repost]').forEach(button => button.addEventListener('click', () => {
    if(button.disabled)return;
    const reposted=toggleLocalRepost(button.dataset.repost);
    if(reposted===null)return;
    button.disabled=true;
    button.setAttribute('aria-pressed',String(reposted));
    button.setAttribute('aria-label',reposted?'Remove local repost':'Repost locally');
    const label=button.querySelector('span');if(label)label.textContent=reposted?'Reposted':'Repost';
    button.classList.add('repost-spin');
    const notice=button.closest('.reel-slide')?.querySelector('[data-repost-feedback]');
    if(notice){
      notice.textContent=reposted?'Reposted in your local Reposts tab':'Local repost removed';
      notice.hidden=false;notice.classList.add('is-visible');
    }
    setTimeout(()=>{if(!button.isConnected)return;button.disabled=false;button.classList.remove('repost-spin');},560);
    setTimeout(()=>{if(notice?.isConnected){notice.classList.remove('is-visible');notice.hidden=true;}},1900);
  }));
  document.querySelectorAll('[data-reel-speed]').forEach(button=>button.addEventListener('click',()=>{
    const video=button.closest('.reel-slide')?.querySelector('video');
    if(!video)return appDialog('Playback speed','<p>This sample reel is an image. Speed controls work on videos only.</p>');
    const rates=[.5,1,1.5,2],next=rates[(rates.indexOf(video.playbackRate)+1)%rates.length];
    video.playbackRate=next;button.querySelector('span').textContent=next+'×';
  }));
  document.querySelectorAll('[data-reel-mute]').forEach(button => button.addEventListener('click', () => {
    if (!button.closest('.reel-slide')?.querySelector('video')) return appDialog('Audio', '<p>This sample reel has no soundtrack.</p>');
    reelAudioEnabled = !reelAudioEnabled;
    applyReelSound();
  }));
  document.querySelectorAll('[data-reel-caption]').forEach(button=>button.addEventListener('click',()=>{
    const details=button.closest('.reel-details');if(!details)return;
    const expanded=details.classList.toggle('caption-expanded');button.setAttribute('aria-pressed',String(expanded));
  }));
  document.querySelectorAll('[data-reel-audio]').forEach(button=>button.addEventListener('click',()=>{
    const reel=getState().reels.find(item=>item.id===button.dataset.reelAudio);if(!reel)return;
    appDialog('Reel audio',`<p class="mb-2 font-bold">${escapeHTML(reel.artist||'Original Audio')} · ${escapeHTML(reel.song||'Original Audio')}</p><p class="text-sm text-slate-500">Audio metadata is from sample content. Licensed catalog and Use Audio from this reel are not connected.</p><button data-own-audio class="mt-4 rounded-xl border p-3">Choose my own audio for a Story</button>`,dialog=>{
      dialog.querySelector('[data-own-audio]').onclick=()=>{dialog.close();openStoryStudio();ssSession.view='editor';ssSession.panel='music';ssRender();};
    });
  }));
  document.querySelectorAll('[data-reel-template]').forEach(button=>button.addEventListener('click',()=>{
    openStoryStudio();ssSession.view='editor';ssSession.panel='restyle';ssRender();
  }));
}
renderCreate = function() {
  const field=(name,label,value,limit)=>`<label class="pc-field">${label}<input data-pc-field="${name}" maxlength="${limit}" value="${escapeHTML(value)}" class="w-full border rounded-xl px-3 py-2 bg-transparent" /></label>`;
  const toggle=(name,label)=>`<label class="pc-toggle"><span>${label}</span><input type="checkbox" data-pc-toggle="${name}" ${pcDraft[name]?'checked':''}></label>`;
  const controls=`<section class="pc-options" aria-label="Post editor options">
    <p class="pc-disclaimer">Reference-inspired draft options · Local preview only; these settings are not sent to a publishing service.</p>
    <h2>Photo and video adjustment</h2>
    <nav class="pc-chips" aria-label="Preview filters">${Object.keys(pcFilters).map(name=>`<button data-pc-filter="${name}" aria-pressed="${pcDraft.filter===name}">${name}</button>`).join('')}</nav>
    <nav class="pc-chips" aria-label="Crop preview ratio">${Object.keys(pcRatios).map(name=>`<button data-pc-ratio="${name}" aria-pressed="${pcDraft.ratio===name}">${name==='Story'?'9:16':name==='Portrait'?'4:5':name==='Square'?'1:1':'Original'}</button>`).join('')}</nav>
    <h2>Details</h2>
    ${field('location','Add location (manual)',pcDraft.location,90)}
    ${field('tags','Tag people (sample @handles, comma-separated)',pcDraft.tags,200)}
    <button type="button" class="cXmusic-trigger" data-cxmusic-open="post">Browse licensed Music Library</button>
    <p class="pc-disclaimer">Test catalog · CC BY 4.0 artist credit required. Audio preview does not mix into exported media.</p>
    <label class="pc-field">Add audio from this device <input type="file" data-pc-audio accept="audio/*" aria-label="Choose optional local audio"></label>
    <div data-pc-audio-preview>${pcDraft.audioUrl?`<p>♫ ${escapeHTML(pcDraft.audioName)}</p><audio src="${pcDraft.audioUrl}" controls></audio><button data-pc-remove-audio type="button">Remove audio</button>`:'<p class="pc-disclaimer">No audio selected. This audio is for review only; it is not mixed into the post.</p>'}</div>
    <label class="pc-field">Audience<select data-pc-audience class="w-full border rounded-xl px-3 py-2 bg-transparent">${['Everyone','Followers','Close Friends'].map(value=>`<option ${pcDraft.audience===value?'selected':''}>${value}</option>`).join('')}</select></label>
    <label class="pc-toggle"><span>Add a poll to this draft</span><input type="checkbox" data-pc-toggle="poll" ${pcDraft.poll?'checked':''}></label>
    <div data-pc-poll class="pc-poll ${pcDraft.poll?'':'hidden'}">${field('pollQuestion','Poll question',pcDraft.pollQuestion,120)}${field('pollOne','Option 1',pcDraft.pollOne,45)}${field('pollTwo','Option 2',pcDraft.pollTwo,45)}<p class="pc-disclaimer">No votes are collected.</p></div>
    <button data-pc-more aria-expanded="${pcDraft.moreOpen}" class="pc-more">More options <i data-lucide="chevron-down" aria-hidden="true"></i></button>
    <div data-pc-advanced class="${pcDraft.moreOpen?'':'hidden'}">${toggle('hideLikes','Hide like and view counts in draft')}${toggle('hideComments','Turn off comments (preview only)')}${toggle('onlyProfile','Only show on sample profile')}${toggle('aiLabel','Add AI-generated content label')}<p class="pc-disclaimer">Actual distribution, privacy and moderation need backend support.</p></div>
    <button data-pc-review class="pc-review" type="button">Review selected options</button>
  </section>`;
  return originalCreate().replace('id="captionInput"', 'id="captionInput" maxlength="2200"').replace('</textarea>', `${escapeHTML(captionDraft)}</textarea>`).replace('</section>', `${controls}</section>`);
};
function pcApplyPreview() {
  const preview=document.getElementById('mediaPreview');if(!preview)return;
  preview.style.filter=pcFilters[pcDraft.filter];
  preview.style.aspectRatio=pcRatios[pcDraft.ratio];
  preview.style.maxHeight=pcDraft.ratio==='Original'?'':'min(65vh,540px)';
  const media=preview.querySelector('img,video');if(media){media.style.width='100%';media.style.height=pcDraft.ratio==='Original'?'auto':'100%';media.style.objectFit='cover';media.style.maxHeight='100%';}
}
function pcReview() {
  const options=[`Audience: ${pcDraft.audience}`,`Preview filter: ${pcDraft.filter}`,`Crop: ${pcDraft.ratio}`,`Location: ${pcDraft.location||'None'}`,`Tagged sample handles: ${pcDraft.tags||'None'}`,`Audio: ${pcDraft.audioName||'None'}`,`Music credit: ${pcDraft.audioCredit||'None'}`,`Poll: ${pcDraft.poll?(pcDraft.pollQuestion||'Untitled'):'Off'}`,`Hide counts: ${pcDraft.hideLikes?'On':'Off'}`,`Comments: ${pcDraft.hideComments?'Off':'On'}`,`Profile only: ${pcDraft.onlyProfile?'Yes':'No'}`,`AI label: ${pcDraft.aiLabel?'On':'Off'}`];
  appDialog('Review post draft',`<ul class="space-y-2">${options.map(value=>`<li>${escapeHTML(value)}</li>`).join('')}</ul><p class="mt-4 text-sm text-slate-500">These are local draft options. No post, poll, tag notification, location or audience change is published.</p>`);
}
// Return through the existing Inbox entry only when this group composer was
// opened here. Direct links cannot rely on the previous history entry.
function cxReturnFromGroupDraft() {
  if (location.hash !== '#messages/group-draft') {
    cxGroupDraft.open = false;
    renderApp();
    return;
  }
  if (history.state?.cxGroupDraft === true) {
    history.back();
    return;
  }
  history.replaceState(null, '', '#messages');
  navigate('messages', null, false);
}
bindRepairEvents = function() {
  originalRepairEvents();
  bindReelControls();
  const on = (selector, fn) => document.querySelectorAll(selector).forEach(button => button.addEventListener('click', () => fn(button)));
  on('[data-cx-group-new]', () => {
    cxGroupDraft.open = true; cxGroupDraft.saved = false;
    if (location.hash !== '#messages/group-draft') history.pushState({cxGroupDraft:true}, '', '#messages/group-draft');
    renderApp();
  });
  on('[data-cx-group-back]', cxReturnFromGroupDraft);
  document.querySelectorAll('[data-cx-group-member]').forEach(input => input.addEventListener('change', () => {
    const id = input.value, state = getState();
    if (!state.users.some(user => user.id === id && user.id !== state.currentUserId)) return;
    cxGroupDraft.members = input.checked
      ? [...new Set([...cxGroupDraft.members, id])].slice(0, 20)
      : cxGroupDraft.members.filter(member => member !== id);
    cxGroupDraft.saved = false;
  }));
  document.querySelector?.('[data-cx-group-note]')?.addEventListener('input', event => {
    cxGroupDraft.note = event.target.value.slice(0, 2000); cxGroupDraft.saved = false;
  });
  on('[data-cx-group-save]', () => {
    const status = document.querySelector('[data-cx-group-status]');
    const valid = getState().users.filter(user => user.id !== getState().currentUserId && cxGroupDraft.members.includes(user.id));
    if (valid.length < 2) {
      if (status) status.textContent = 'Select at least two valid sample people.'; return;
    }
    cxGroupDraft.saved = true;
    if (status) status.textContent = 'Group draft saved for this browser session only. No invitation or message sent.';
  });
  on('[data-cx-voice-start]', () => { void cxVoiceStart(); });
  on('[data-cx-voice-stop]', cxVoiceStop);
  on('[data-cx-voice-delete]', cxVoiceDelete);
  on('[data-cx-unavailable]', button => {
    const kind = button.dataset.cxUnavailable;
    const label = kind === 'voice' ? 'Voice calls' : kind === 'video' ? 'Video calls' : 'Offline P2P';
    appDialog(label + ' unavailable', '<p>There is no verified authenticated signaling, call transport, or nearby encrypted link in this browser preview. No call or connection was started.</p>');
  });

  // The group composer is a real browser-history layer, not a modal that hijacks Android Back.
  // Mark a successfully submitted comment before the base click handler rerenders the screen.
  document.querySelectorAll('[data-comment-send]').forEach(button => button.addEventListener('click', () => {
    const id = button.dataset.commentSend;
    const input = [...document.querySelectorAll('[data-comment-input]')].find(el => el.dataset.commentInput === id);
    if (input?.value.trim()) submittingCommentId = id;
  }, { capture: true }));
  on('[data-feed-filter]', button => { appFeedFilter = button.dataset.feedFilter; renderApp(); });
  document.getElementById('activityButton')?.addEventListener('click', openSampleActivity);
  on('[data-story-create]', () => openStoryStudio());
  on('[data-post-options]', button => openSamplePostOptions(button.dataset.postOptions));
  document.querySelectorAll('[data-feed-media]').forEach(media => media.addEventListener('dblclick', () => {
    const post = getState().posts.find(item => item.id === media.dataset.feedMedia);
    if (!post || post.liked) return;
    [...document.querySelectorAll('[data-like]')].find(button => button.dataset.like === post.id)?.click();
  }));
  on('[data-profile-filter]', button => { appProfileFilter = button.dataset.profileFilter; renderApp(); });
  on('[data-explore-filter]', button => { appExploreFilter=button.dataset.exploreFilter;renderApp(); });
  on('[data-explore-tag]', button => { const state=getState();state.searchQuery='#'+button.dataset.exploreTag;appExploreFilter='all';saveState(state);renderApp(); });
  on('[data-open-local-item]', button => openGridMedia(button.dataset.openLocalItem));
  on('[data-profile-user]', button => {
    const state = getState();
    const user = userById(state, button.dataset.profileUser);
    if (!user) return;
    navigate('profile', user.id === state.currentUserId ? null : user.id);
  });
  on('[data-profile-back]', () => {
    // Use the origin stored on this history entry. Mutable session flags
    // fail after browser Back/Forward restores the same creator profile.
    if (location.hash.startsWith('#profile/') && typeof history.state?.cxProfileOrigin === 'string') {
      history.back();
    } else {
      // A directly opened public-profile URL has no known in-app origin.
      // Replace it with Home; pushing Home would cause a Back -> Profile loop.
      history.replaceState(null, '', '#home');
      navigate('home', null, false);
    }
  });
  on('[data-open-story]', button => { storyMotionLastOpener = button; openSampleStory(button.dataset.openStory); });
  document.getElementById('sampleModeInfo')?.addEventListener('click', () => appDialog('Sample mode', '<p>Stories, likes, follows, saved items, profile edits and comments use sample data in this browser. Other people using this browser may see them.</p><p class="mt-3">Message drafts are never delivered. Publishing is not connected. Drafts are cleared on logout. Your Cognito account is separate from the sample profile.</p>'));
  document.getElementById('captionInput')?.addEventListener('input', event => { captionDraft = event.target.value.slice(0, 2200); });
  document.getElementById('mediaInput')?.addEventListener('change', pcApplyPreview);
  document.querySelector?.('[data-pc-audio]')?.addEventListener('change',event=>{
    const file=event.target.files?.[0];if(!file)return;
    if(!file.type.startsWith('audio/')||!file.size||file.size>20*1024*1024){alert('Choose an audio file up to 20 MB.');event.target.value='';return;}
    if(pcDraft.audioUrl)URL.revokeObjectURL(pcDraft.audioUrl);
    pcDraft.audioUrl=URL.createObjectURL(file);pcDraft.audioName=file.name;
    const box=document.querySelector?.('[data-pc-audio-preview]');if(box){box.innerHTML='';const name=document.createElement('p');name.textContent='♫ '+file.name;const player=document.createElement('audio');player.src=pcDraft.audioUrl;player.controls=true;box.append(name,player);}
  });
  on('[data-pc-remove-audio]',()=>{if(pcDraft.audioUrl)URL.revokeObjectURL(pcDraft.audioUrl);pcDraft.audioUrl='';pcDraft.audioName='';const box=document.querySelector?.('[data-pc-audio-preview]');if(box)box.textContent='No audio selected.';});
  const updatePressed=(selector,chosen)=>document.querySelectorAll(selector).forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[selector==='[data-pc-filter]'?'pcFilter':'pcRatio']===chosen)));
  on('[data-pc-filter]', button=>{pcDraft.filter=button.dataset.pcFilter;updatePressed('[data-pc-filter]',pcDraft.filter);pcApplyPreview();});
  on('[data-pc-ratio]', button=>{pcDraft.ratio=button.dataset.pcRatio;updatePressed('[data-pc-ratio]',pcDraft.ratio);pcApplyPreview();});
  document.querySelectorAll('[data-pc-field]').forEach(input=>input.addEventListener('input',()=>{const key=input.dataset.pcField;pcDraft[key]=input.value.slice(0,key==='tags'?200:key==='location'?90:key==='pollQuestion'?120:45);}));
  document.querySelector?.('[data-pc-audience]')?.addEventListener('change',event=>{pcDraft.audience=['Everyone','Followers','Close Friends'].includes(event.target.value)?event.target.value:'Everyone';});
  document.querySelectorAll('[data-pc-toggle]').forEach(input=>input.addEventListener('change',()=>{const key=input.dataset.pcToggle;pcDraft[key]=input.checked;if(key==='poll')document.querySelector?.('[data-pc-poll]')?.classList.toggle('hidden',!pcDraft.poll);}));
  on('[data-pc-more]',button=>{pcDraft.moreOpen=!pcDraft.moreOpen;button.setAttribute('aria-expanded',String(pcDraft.moreOpen));document.querySelector?.('[data-pc-advanced]')?.classList.toggle('hidden',!pcDraft.moreOpen);});
  on('[data-pc-review]',pcReview);
  pcApplyPreview();
  on('[data-edit-sample]', () => {
    const me = currentUser(getState());
    appDialog('Edit sample profile', `<form data-edit-sample-form><label>Name<input data-sample-name value="${escapeHTML(me.fullName)}" maxlength="80" required class="w-full border rounded-lg p-3 mt-1 mb-4 bg-transparent"></label><label>Bio<textarea data-sample-bio maxlength="150" class="w-full border rounded-lg p-3 mt-1 bg-transparent">${escapeHTML(me.info)}</textarea></label><p class="text-xs text-slate-500 my-3">Saved in this browser. Your Cognito account is unchanged.</p><button class="gradient-main rounded-lg p-3 text-white">Save</button></form>`, dialog => {
      dialog.querySelector('form').onsubmit = event => {
        event.preventDefault();
        const name = dialog.querySelector('[data-sample-name]').value.trim();
        if (!name) return;
        const state = getState(), user = currentUser(state);
        user.fullName = name.slice(0, 80); user.info = dialog.querySelector('[data-sample-bio]').value.slice(0, 150);
        saveState(state); dialog.close(); renderApp();
      };
    });
  });
};
renderApp = function() {
  const cxRoute = getState();
  const priorReel = reelQuality?.snapshot();
  reelQuality?.dispose();reelQuality=null;
  const reelOwnerChanged=reelCommentOwnerId!==cxRoute.currentUserId;
  if(reelOwnerChanged){reelCommentOwnerId=cxRoute.currentUserId;reelCommentDrafts.clear();reelAudioEnabled=false;closeAppDialog();}
  document.body.classList.toggle('cx-reels-route',cxRoute.activeTab==='reels');
  if (cxLocalMessagingOwnerId !== cxRoute.currentUserId) {
    // Do not leak in-memory group drafts or voice object URLs across local personas.
    cxVoiceDiscardActive();
    for (const url of cxVoiceDrafts.values()) URL.revokeObjectURL(url);
    cxVoiceDrafts.clear();
    cxGroupDraft = { open: false, members: [], note: '', saved: false };
    cxVoiceNotice = '';
    cxLocalMessagingOwnerId = cxRoute.currentUserId;
    reelPendingOpenId = null; reelReturnId = null;
  }
  if ((cxVoiceRecorder || cxVoiceStream || cxVoiceChatId) && (cxRoute.activeTab !== 'messages' || cxRoute.chatUserId !== cxVoiceChatId)) cxVoiceDiscardActive();
  cxGroupDraft.open = cxRoute.activeTab === 'messages' && !cxRoute.chatUserId && location.hash === '#messages/group-draft';
  if (document.getElementById('authOverlay')?.style.display !== 'none') closeAppDialog();
  const desiredId = reelPendingOpenId || reelReturnId;
  reelRenderInitial = cxRoute.activeTab==='reels' ? (
    !reelPendingOpenId && priorReel && priorReel.id===desiredId && !reelOwnerChanged
      ? priorReel : {id:desiredId,time:0,paused:false}
  ) : null;
  // Preserve only browser-local unsent comments when likes/saves/tabs trigger a rerender.
  document.querySelectorAll('[data-comment-input]').forEach(input => {
    const id = input.dataset.commentInput;
    if (id === submittingCommentId) delete localCommentDrafts[id];
    else localCommentDrafts[id] = input.value.slice(0, 2000);
  });
  originalRenderApp();
  document.querySelectorAll('[data-comment-input]').forEach(input => {
    input.value = localCommentDrafts[input.dataset.commentInput] || '';
  });
  submittingCommentId = null;
  // Failed sample media is visibly marked, with no repeated network retry loop.
  document.querySelectorAll('main .feed-media img, main .feed-media video, main .explore-grid img, main .explore-grid video, main .app-media-grid img, main .app-media-grid video').forEach(media => {
    const unavailable = () => { if (media.isConnected) media.parentElement?.classList.add('cx-media-unavailable'); };
    media.addEventListener('error', unavailable, { once: true });
    if (media.tagName === 'IMG' && media.complete && media.currentSrc && media.naturalWidth === 0) unavailable();
  });
  reelPendingOpenId = null;
  reelRenderInitial = null;

};
// A dialog consumes Escape itself; otherwise close the routed group draft first.
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || location.hash !== '#messages/group-draft') return;
  if (document.querySelector?.('dialog[open]')) return;
  event.preventDefault();
  cxReturnFromGroupDraft();
});
logout = function() { reelQuality?.dispose();reelQuality=null;reelCommentDrafts.clear();reelCommentOwnerId=null; window.CrushXHighlights?.logout?.(); cxVoiceDiscardActive(); for (const url of cxVoiceDrafts.values()) URL.revokeObjectURL(url); cxVoiceDrafts.clear(); cxGroupDraft = { open: false, members: [], note: '', saved: false }; cxVoiceNotice = ''; closeAppDialog(); for (const id of Object.keys(localCommentDrafts)) delete localCommentDrafts[id]; reelAudioEnabled = false; reelPendingOpenId = null; reelReturnId = null; captionDraft = ''; if(pcDraft.audioUrl)URL.revokeObjectURL(pcDraft.audioUrl);pcDraft=pcFresh(); originalLogout(); };
