import {randomUUID,createHash} from 'node:crypto';
import {HighlightError} from '../src/domain.mjs';
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const codeStatus={UNAUTHENTICATED:401,FORBIDDEN:403,NOT_FOUND:404,GONE:410,INVALID:400,TITLE:400,CROP:400,COVER:400,SELECTION:400,STORY_UNAVAILABLE:409,IDEMPOTENCY:409,CONFLICT:409,STALE_CURSOR:409,LIMIT:413,BUSY:503,RATE:429};
const fail=(code,message)=>{throw new HighlightError(code,message);};
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
function reply(res,code,body,extra={}){const data=Buffer.from(JSON.stringify(body));res.writeHead(code,{...headers,'Content-Type':'application/json; charset=utf-8','Content-Length':data.length,...extra});res.end(data);}
async function readBody(req,max){
 const declared=req.headers['content-length'];
 if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>max))fail('LIMIT','Request too large.');
 const chunks=[];let size=0;let oversized=false;
 // Stop retaining bytes immediately on overflow. Close the connection rather than drain unbounded input.
 for await(const chunk of req){size+=chunk.length;if(size>max){oversized=true;break;}chunks.push(chunk);}
 if(oversized)fail('LIMIT','Request too large.');
 return Buffer.concat(chunks);
}
function intParam(value,fallback){if(value===null)return fallback;if(!/^\d{1,12}$/.test(value))fail('INVALID','Invalid numeric parameter.');const n=Number(value);if(!Number.isSafeInteger(n))fail('INVALID','Invalid numeric parameter.');return n;}
function rangeHeader(range,size){
 if(range==null)return null;
 if(typeof range!=='string'||range.length>80)return false;
 const m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||(!m[1]&&!m[2]))return false;
 let start,end;if(!m[1]){const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<=0)return false;start=Math.max(0,size-n);end=size-1;}
 else{start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),size-1):size-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return false;}
 return {start,end};
}
function sendMedia(req,res,m){const range=rangeHeader(req.headers.range,m.bytes.length),base={...headers,'Content-Type':m.mime,'Accept-Ranges':'bytes','Content-Disposition':'inline'};
 if(range===false){res.writeHead(416,{...base,'Content-Range':'bytes */'+m.bytes.length,'Content-Length':0});return res.end();}
 const content=range?m.bytes.subarray(range.start,range.end+1):m.bytes;
 res.writeHead(range?206:200,{...base,'Content-Length':content.length,...(range?{'Content-Range':'bytes '+range.start+'-'+range.end+'/'+m.bytes.length}:{})});res.end(req.method==='HEAD'?undefined:content);
}
/** Bounded single-process limiter for reference service. Replace with distributed gateway limits. */
export function makeRateLimiter({windowMs=60000,read=300,write=30,upload=5,maxActors=10000,clock=Date.now}={}){
 const entries=new Map();return (actor,kind)=>{const now=clock(),key=actor+':'+kind,limit=kind==='upload'?upload:kind==='write'?write:read;let e=entries.get(key);
  if(!e||e.expires<=now){if(entries.size>=maxActors){for(const [k,v]of entries)if(v.expires<=now)entries.delete(k);if(entries.size>=maxActors&&!entries.has(key))return false;}e={count:0,expires:now+windowMs};entries.set(key,e);}
  if(e.count>=limit)return false;e.count++;return true;
 };
}
/** Host must provide real session verification and CSRF/mutation-origin checks.
 * No auth bypass, default tokens, or public deployment entrypoint.
 */
export function createHighlightsHttpHandler({repo,verifySession,authorizeMutation,normalizeCover,rateLimit=makeRateLimiter(),log=()=>{}}){
 if(!repo||typeof verifySession!=='function'||typeof authorizeMutation!=='function'||typeof normalizeCover!=='function'||typeof rateLimit!=='function')throw Error('Repository, verified auth, CSRF gate, decoder and rate limiter required.');
 return async (req,res)=>{
  const trace=randomUUID();res.setHeader('X-Request-Id',trace);
  try{
   const u=new URL(req.url,'http://local.invalid'), raw=u.pathname.split('/').slice(1);
   if(raw[0]!=='v1'||raw[1]!=='highlights')return reply(res,404,{code:'NOT_FOUND',message:'Route unavailable.'});
   const p=raw.slice(2).map(x=>decodeURIComponent(x));if(p.some(x=>!validId(x)))fail('INVALID','Invalid route.');
   const session=await verifySession(req);if(session?.verified!==true||!validId(session.subject))fail('UNAUTHENTICATED','Sign in required.');
   const actor=session.subject, method=req.method,writing=method==='POST';
   if(!['GET','HEAD','POST'].includes(method))return reply(res,405,{code:'METHOD',message:'Method not allowed.'},{Allow:'GET, HEAD, POST'});
   const isUpload=writing&&p.join('/')==='me/covers';
   if(!await rateLimit(actor,isUpload?'upload':writing?'write':'read'))fail('RATE','Too many requests. Try again later.');
   if(writing&&!await authorizeMutation(req,session))fail('FORBIDDEN','Mutation authorization rejected.');
   const opts={limit:intParam(u.searchParams.get('limit'),25),cursor:u.searchParams.get('cursor')||undefined};
   if(p[0]==='me'){
    if(writing&&p.length===2&&p[1]==='mutations'){
     if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))fail('INVALID','JSON required.');
     let command;try{command=JSON.parse((await readBody(req,32768)).toString('utf8'));}catch(e){if(e instanceof HighlightError)throw e;fail('INVALID','Invalid JSON.');}
     return reply(res,200,repo.mutate(actor,command));
    }
    if(isUpload){const mime=req.headers['content-type'];if(!['image/jpeg','image/png','image/webp','application/octet-stream'].includes(mime))fail('INVALID','Unsupported cover format.');
     const requestId=req.headers['idempotency-key'];if(!validId(requestId))fail('INVALID','Cover request identifier required.');
     const body=await readBody(req,12*1024*1024),hash=createHash('sha256').update(body).digest('hex'),clean=await normalizeCover(body);
     return reply(res,200,repo.uploadCover(actor,{requestId,originalDigest:hash,bytes:clean}));
    }
    if(!writing&&p.length===2&&p[1]==='archive')return reply(res,200,repo.archiveStories(actor,opts));
    if(!writing&&p.length===2&&p[1]==='events')return reply(res,200,repo.events(actor,{after:intParam(u.searchParams.get('after'),0),limit:intParam(u.searchParams.get('limit'),100)}));
    if(!writing&&p.length===3&&p[1]==='receipts'){const receipt=repo.receipt(actor,p[2]);return reply(res,receipt?200:404,receipt||{code:'NOT_FOUND',message:'Receipt unavailable.'});}
    if(!writing&&p.length===4&&p[1]==='archive'&&['media','poster'].includes(p[3]))return sendMedia(req,res,repo.archiveMedia(actor,p[2],p[3]==='poster'));
    if(!writing&&p.length===4&&p[1]==='covers'&&p[3]==='media')return sendMedia(req,res,repo.ownerCover(actor,p[2]));
   }
   if(!writing&&p[0]==='profiles'&&p[2]==='collections'){
    const owner=p[1];
    if(p.length===3)return reply(res,200,repo.list(owner,actor,{...opts,archived:u.searchParams.get('archived')==='true'}));
    if(p.length===4)return reply(res,200,repo.detail(owner,actor,p[3]));
    if(p.length===5&&p[4]==='cover')return sendMedia(req,res,repo.mediaForHighlight(owner,actor,p[3],'cover'));
    if(p.length===7&&p[4]==='stories'&&['media','poster'].includes(p[6]))return sendMedia(req,res,repo.mediaForHighlight(owner,actor,p[3],p[6]==='media'?'story':'poster',p[5]));
   }
   return reply(res,404,{code:'NOT_FOUND',message:'Route unavailable.'});
  }catch(e){
   const known=e instanceof HighlightError,code=known?(codeStatus[e.code]||400):500;
   // No titles, media IDs, paths, raw request bodies, cookies or tokens in telemetry.
   try{log({trace,status:code,code:known?e.code:'INTERNAL'});}catch{}
   if(!res.headersSent&&!res.destroyed)reply(res,code,{code:known?e.code:'INTERNAL',message:known?e.message:'Request failed. Please retry.'},code===429?{'Retry-After':'60'}:{});
   else if(!res.writableEnded)res.end();
  }
 };
}
