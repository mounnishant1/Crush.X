import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,dirname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const base=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const mime={'.html':'text/html; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.jpg':'image/jpeg','.png':'image/png'};
const port=Number(process.env.PORT||4173);
createServer(async(req,res)=>{try{
 if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);return res.end();}
 const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 const enginePath=resolve(base,'..','story-motion-x.js');
 const path=pathname==='/story-motion-x.js'?enginePath:resolve(base,'.'+(pathname==='/'?'/demo/index.html':pathname));
 const allowed=pathname==='/story-motion-x.js'?path===enginePath:(path.startsWith(base+sep)&&['demo','src'].includes(path.slice(base.length+1).split(sep)[0]));
 if(!allowed||!mime[extname(path)]){res.writeHead(404);return res.end('Not found');}
 const bytes=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'"});
 res.end(req.method==='HEAD'?undefined:bytes);
 }catch{res.writeHead(404);res.end('Not found');}
}).listen(port,'127.0.0.1',()=>console.log('CrushX Highlights demo: http://127.0.0.1:'+port));
