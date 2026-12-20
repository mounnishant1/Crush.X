/** Minimal DOM harness: tests actual controller event handlers, NOT browser layout or native gestures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand,emptyState,projectHighlights} from '../src/domain.mjs';
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.attrs={};this.style={};this.listeners={};this._text='';this.className='';this.classList={add:x=>this.className+=' '+x};this.isConnected=true;this.scrollLeft=0;this.clientWidth=300;this.clientHeight=300;this.disabled=false;}
 set textContent(v){this._text=String(v);this.children=[];} get textContent(){return this._text+this.children.map(c=>c.textContent).join('');}
 append(...nodes){this.children.push(...nodes);} replaceChildren(...nodes){this.children=nodes;}
 setAttribute(k,v){this.attrs[k]=String(v);}getAttribute(k){return this.attrs[k];}
 addEventListener(k,f){(this.listeners[k]||=[]).push(f);}removeEventListener(k,f){this.listeners[k]=(this.listeners[k]||[]).filter(g=>f!==g);}
 emit(k,props={}){for(const f of this.listeners[k]||[])f({target:this,preventDefault(){},...props});}
 querySelector(selector){return this.walk().find(n=>selector.startsWith('.')?n.className.split(' ').includes(selector.slice(1)):n.tagName===selector)||null;}
 walk(){return this.children.flatMap(c=>[c,...c.walk()]);}
 getContext(){return{clearRect(){},drawImage(){},fillRect(){},fillStyle:''};}
 click(){if(!this.disabled)this.emit('click');}
}
const doc=new Element('document');doc.createElement=t=>new Element(t);doc.hidden=false;
globalThis.document=doc;globalThis.location={href:'https://demo.example/',origin:'https://demo.example'};
globalThis.Image=class{constructor(){this.naturalWidth=540;this.naturalHeight=960;}set src(v){queueMicrotask(()=>this.onload?.());}};
globalThis.requestAnimationFrame=()=>1;globalThis.cancelAnimationFrame=()=>{};
const {mountHighlights}=await import('../src/highlights-ui.mjs');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('actual controller create, gallery crop, playback, rename, QR, copy, archive/restore/delete',async()=>{
 const owner='owner',story=(id,title)=>({id,title,date:'2026-06-11',duration:5,src:'https://demo.example/'+id+'.jpg',ownerId:owner,status:'archived',mediaStatus:'ready',retained:true,kind:'image',audience:'public'});
 const stories=[story('s1','First'),story('s2','Second')],assets=[];let state=emptyState(),idx=0,copied='',upload=0,sent=0,shares=0,mutations=0,failNext=false;
 const service={ownerId:owner,isOwner:true,isDemo:true,snapshot:async()=>({highlights:projectHighlights(state,{ownerId:owner,viewer:{id:owner},stories,assets}),archived:projectHighlights(state,{ownerId:owner,viewer:{id:owner},stories,assets,archived:true}),stories,assets}),
  mutate:async command=>{mutations++;if(failNext){failNext=false;throw Error('Network unavailable');}const out=applyCommand(state,{actorId:owner,now:100+idx,newId:'id'+ ++idx,stories,assets},command);state=out.state;return out.result;},
  uploadCover:async()=>{upload++;const a={id:'cover1',src:'https://demo.example/cover.jpg',ownerId:owner,status:'ready',kind:'highlight-cover'};assets.push(a);return a;},
  link:id=>'https://demo.example/h/'+id,copyLink:async link=>{copied=link;},sendTo:async()=>{sent++;},shareExternal:async()=>{shares++;}};
 const root=new Element('main'),controller=mountHighlights(root,service);
 const nodes=()=>root.walk(),find=(name)=>nodes().find(n=>n.tagName==='button'&&(n.getAttribute('aria-label')===name||n.textContent===name));
 const click=async name=>{const b=find(name);assert.ok(b,'missing '+name);b.click();await settle();await settle();};
 const inputTitle=async title=>{const n=nodes().find(n=>n.id==='hx-name');assert.ok(n);n.value=title;n.emit('input');await settle();};
 try{
 await settle();assert.ok(find('New highlight'));await click('+ Create');await click('＋   New highlight');assert.equal(find('Continue').disabled,true);
 await click('Select First');await click('Select Second');assert.equal(find('Select First').getAttribute('aria-pressed'),'true');await click('Continue');await inputTitle('Weekend');
 await click('Change cover');await click('Cover from Second');const range=nodes().find(x=>x.type==='range');range.value='2';range.emit('input');
 const file=nodes().find(x=>x.type==='file');file.files=[{name:'cover.jpg'}];file.emit('change');await settle();await settle();assert.equal(upload,1);await click('Use cover');
 failNext=true;await click('Save');assert.ok(root.textContent.includes('Network unavailable'));await click('Save');assert.ok(find('View Weekend'));assert.equal(state.highlights.length,1);assert.equal(state.highlights[0].cover.id,'cover1');
 await click('View Weekend');assert.ok(find('Next'));await click('Pause');assert.ok(find('Play'));await click('Next');await click('Close viewer');assert.ok(find('View Weekend'));
 await click('Manage Weekend');await click('Edit highlight');await inputTitle('Memories');await click('Story archive');await click('Select Second');await click('Save');assert.ok(find('View Memories'));assert.deepEqual(state.highlights[0].storyIds,['s1']);
 await click('Manage Memories');await click('Show QR code');assert.ok(nodes().find(x=>x.getAttribute('aria-label')==='QR code for highlight link'));await click('Copy link');assert.ok(copied.startsWith('https://demo.example/h/id'));
 await click('Manage Memories');await click('Send to…');assert.equal(sent,1);await click('Manage Memories');await click('Share to…');assert.equal(shares,1);
 await click('Manage Memories');await click('Archive highlight');const dlg=nodes().find(x=>x.getAttribute('role')==='dialog');dlg.walk().find(x=>x.tagName==='button'&&x.textContent==='Archive').click();await settle();await settle();assert.equal(state.highlights[0].status,'archived');
 await click('Archive');await click('Restore');assert.equal(state.highlights[0].status,'active');await click('Back');await click('Manage Memories');await click('Delete highlight');await click('Delete');assert.equal(state.highlights[0].status,'deleted');assert.equal(stories.length,2);assert.equal(mutations,6);
 }finally{controller.destroy();}
});
test('visitor UI does not display create, archive or manage actions',async()=>{
 const root=new Element('main');const c=mountHighlights(root,{isOwner:false,snapshot:async()=>({highlights:[],archived:[],stories:[],assets:[]})});await settle();
 try{assert.ok(root.textContent.includes('No highlights to show.'));assert.ok(!root.textContent.includes('Create'));assert.ok(!root.textContent.includes('Archive'));}finally{c.destroy();}
});
