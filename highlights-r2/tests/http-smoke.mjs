import {spawn} from 'node:child_process';
import assert from 'node:assert/strict';
const p=spawn(process.execPath,['demo/server.mjs'],{env:{...process.env,PORT:'4187'},stdio:['ignore','pipe','pipe']});
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Server launch timeout')),5000);p.stdout.once('data',()=>{clearTimeout(timer);resolve();});p.once('error',reject);});
 for(const path of ['/','/src/highlights-ui.mjs','/src/domain.mjs','/src/highlights.css','/demo/demo-service.mjs','/demo/media/night.jpg']){const r=await fetch('http://127.0.0.1:4187'+path);assert.equal(r.status,200);assert.ok((await r.arrayBuffer()).byteLength>0);console.log('PASS 200 '+path);}
 const r=await fetch('http://127.0.0.1:4187/package.json');assert.equal(r.status,404);console.log('PASS 404 /package.json');
}finally{p.kill();}
