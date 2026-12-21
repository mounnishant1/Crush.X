import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {HighlightError} from '../src/domain.mjs';
const script=fileURLToPath(new URL('./normalize-cover.py',import.meta.url));
/** Host can replace this with its sandboxed image pipeline. */
export function createCoverNormalizer({python=process.env.PYTHON||'python',timeoutMs=12000,maxConcurrent=2}={}){
 let inFlight=0;
 return async bytes=>{
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>12*1024*1024)throw new HighlightError('LIMIT','Cover image exceeds 12 MB.');
  if(inFlight>=maxConcurrent)throw new HighlightError('BUSY','Image service busy. Try again.');
  inFlight++;
  try{return await new Promise((resolve,reject)=>{
   const child=spawn(python,[script],{stdio:['pipe','pipe','ignore'],windowsHide:true});let chunks=[],size=0,done=false;
   const finish=(error,value)=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve(value);};
   const timer=setTimeout(()=>{child.kill();finish(new HighlightError('BUSY','Image processing timed out.'));},timeoutMs);
   child.on('error',()=>finish(new HighlightError('BUSY','Image decoder unavailable.')));
   child.stdout.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){child.kill();finish(new HighlightError('LIMIT','Cover rendition is too large.'));}else chunks.push(chunk);});
   child.stdin.on('error',()=>{});child.on('close',code=>{if(code!==0||!size)finish(new HighlightError('INVALID','Cover is not a supported image.'));else finish(null,Buffer.concat(chunks));});
   child.stdin.end(bytes);
  });}finally{inFlight--;}
 };
}
