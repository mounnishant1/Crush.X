import {applyCommand,emptyState,projectHighlights,eligibleStory} from '../src/domain.mjs';
const OWNER='demo_owner', KEY='crushx-highlights-r1-demo';
const storyFixtures=[
  {id:'s1',title:'Golden hour',date:'2026-05-14',duration:5,src:'/demo/media/golden.jpg',audience:'public'},
  {id:'s2',title:'Mountain escape',date:'2026-06-11',duration:5,src:'/demo/media/mountain.jpg',audience:'public'},
  {id:'s3',title:'Night drive',date:'2026-07-10',duration:5,src:'/demo/media/night.jpg',audience:'followers'},
  {id:'s4',title:'Quiet morning',date:'2026-08-09',duration:5,src:'/demo/media/morning.jpg',audience:'closeFriends'},
].map(s=>({...s,ownerId:OWNER,status:'archived',mediaStatus:'ready',retained:true,kind:'image'}));
const fresh=()=>({state:emptyState(),stories:storyFixtures,assets:[]});
function get(){try{const raw=localStorage.getItem(KEY);return raw?JSON.parse(raw):fresh();}catch{throw Error('Demo storage unreadable. Please reset the demo.');}}
function save(next){try{localStorage.setItem(KEY,JSON.stringify(next));}catch{throw Error('Storage is full or unavailable. Your previous saved highlights are unchanged.');}}
const uuid=()=>crypto.randomUUID().replaceAll('-','');
async function normalize(file){
  if(!file || !['image/jpeg','image/png','image/webp','image/avif'].includes(file.type)||file.size>15*1024*1024)throw Error('Choose a JPG, PNG, WebP or AVIF up to 15 MB.');
  const bitmap=await createImageBitmap(file);try{
    if(bitmap.width<1||bitmap.height<1||bitmap.width*bitmap.height>50e6)throw Error('Unsupported image dimensions.');
    const scale=Math.min(1,960/Math.max(bitmap.width,bitmap.height));
    const c=document.createElement('canvas');c.width=Math.max(1,Math.round(bitmap.width*scale));c.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(bitmap,0,0,c.width,c.height);
    return c.toDataURL('image/jpeg',.84);
  }finally{bitmap.close();}
}
export function makeDemoService(){
  return {
    ownerId:OWNER, isOwner:true, isDemo:true,
    async snapshot(){const d=get(),context={ownerId:OWNER,viewer:{id:OWNER},stories:d.stories,assets:d.assets};
      return {highlights:projectHighlights(d.state,context),archived:projectHighlights(d.state,{...context,archived:true}),
        stories:d.stories.filter(s=>eligibleStory(s,OWNER)),assets:d.assets.filter(a=>a.status==='ready')};
    },
    async mutate(command){const d=get(),out=applyCommand(d.state,{actorId:OWNER,now:Date.now(),newId:uuid(),stories:d.stories,assets:d.assets},command);
      if(!out.replayed)save({...d,state:out.state});return out.result;
    },
    async uploadCover(file){const src=await normalize(file), d=get(), asset={id:uuid(),src,ownerId:OWNER,kind:'highlight-cover',status:'ready'};
      save({...d,assets:[...d.assets,asset]});return asset;},
    async importStory(file){const src=await normalize(file),d=get(), story={id:uuid(),src,title:file.name.replace(/\.[^.]+$/,''),date:new Date().toISOString().slice(0,10),duration:5,ownerId:OWNER,status:'archived',mediaStatus:'ready',retained:true,kind:'image',audience:'public'};
      save({...d,stories:[...d.stories,story]});return story;},
    link(id){return new URL('/?highlight='+encodeURIComponent(id),location.origin).href;},
    async copyLink(link){await navigator.clipboard.writeText(link);},
    async shareExternal({link,title}){if(navigator.share){await navigator.share({title,url:link}); return 'Shared via system sheet.';}await navigator.clipboard.writeText(link);return 'Link copied (system sharing is unavailable).';},
    // No fake DM send: the real app supplies sendTo via its existing recipient sheet.
    reset(){localStorage.removeItem(KEY);}
  };
}
