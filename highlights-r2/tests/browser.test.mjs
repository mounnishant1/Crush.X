import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
// PLAYWRIGHT_MODULE/CHROMIUM_EXECUTABLE select an isolated CI installation,
// matching the root browser suites; local runs fall back to a plain install.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const executablePath=process.env.CHROMIUM_EXECUTABLE||process.env.CHROMIUM_PATH;
const browser=await chromium.launch({...(executablePath?{executablePath}:{}),headless:true,args:['--no-sandbox']});
const root=fileURLToPath(new URL('../',import.meta.url));
const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:2,permissions:['clipboard-read','clipboard-write']});
const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));let n=0;
const ok=m=>console.log('PASS '+(++n)+' — '+m);
const button=(name,exact=true)=>page.getByRole('button',{name,exact});
const expectVisible=async loc=>{await loc.waitFor({state:'visible'});assert.ok(await loc.isVisible());};
const shot=name=>page.screenshot({path:root+'evidence/'+name+'.png'});
try{
 await page.goto(process.env.DEMO_URL||'http://127.0.0.1:4173/');
 await expectVisible(button('New highlight'));await shot('01-profile');ok('Owner profile has New highlight entry');
 await button('+ Create').click();await expectVisible(page.getByRole('dialog').getByRole('button',{name:/New highlight/}));await page.getByRole('dialog').getByRole('button',{name:/New highlight/}).click();ok('Create menu launches story archive');
 await expectVisible(button('Select Golden hour'));assert.equal(await button('Continue').isEnabled(),false);
 await button('Select Golden hour').click();await button('Select Mountain escape').click();assert.equal(await button('Select Golden hour').getAttribute('aria-pressed'),'true');await shot('02-picker');ok('Multiple archived stories selected; Continue gated');
 await button('Continue').click();await page.locator('#hx-name').fill('Weekend');await button('Change cover').click();await button('Cover from Mountain escape').click();await page.getByRole('slider',{name:'Cover zoom'}).fill('2');await shot('03-cover');ok('Story cover selection and zoom');
 await page.locator('input[type=file]').setInputFiles(root+'demo/media/night.jpg');await page.getByRole('button',{name:'Use cover'}).waitFor();await page.waitForFunction(()=>!document.querySelector('.hx-loading'));await page.getByRole('slider',{name:'Cover zoom'}).fill('1.7');const preview=page.locator('.hx-crop-preview');const box=await preview.boundingBox();await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);await page.mouse.down();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.45,{steps:6});await page.mouse.up();await button('Use cover').click();await shot('04-edit');ok('Gallery image uploaded locally and crop committed');
 await button('Save').click();await expectVisible(button('View Weekend'));await shot('05-created');ok('Saved highlight appears on profile');
 await page.reload();await expectVisible(button('View Weekend'));ok('Highlight persists across reload');
 await button('View Weekend').click();await expectVisible(button('Next'));await expectVisible(page.locator('.hx-player-media'));await shot('06-viewer');await button('Pause').click();await expectVisible(button('Play'));await button('Next').click();assert.equal(await page.locator('.hx-player-media').getAttribute('alt'),'Mountain escape');await button('Close viewer').click();ok('Viewer opens, pause and next, close returns to profile');
 const orb=button('View Weekend');const r=await orb.boundingBox();await page.mouse.move(r.x+r.width/2,r.y+r.height/2);await page.mouse.down();await page.waitForTimeout(650);await page.mouse.up();await expectVisible(button('Edit highlight'));await shot('07-menu');ok('Touch-style long press opens management sheet');
 await button('Edit highlight').click();await page.locator('#hx-name').fill('Memories');await button('Story archive').click();await button('Select Night drive').click();await button('Save').click();await expectVisible(button('View Memories'));ok('Rename and add more archived stories');
 await button('Manage Memories').click();await button('Show QR code').click();await expectVisible(page.getByRole('img',{name:'QR code for highlight link'}));await shot('08-qr');ok('QR generated locally from real demo deep link');
 await button('Copy link').click();await expectVisible(page.getByText('Link copied',{exact:true}));const copied=await page.evaluate(()=>navigator.clipboard.readText());assert.ok(copied.includes('?highlight='));ok('Copy link uses clipboard');
 await button('Manage Memories').click();await button('Archive highlight').click();await expectVisible(page.getByText('Archive highlight?',{exact:true}));await page.getByRole('dialog').getByRole('button',{name:'Archive',exact:true}).click();await page.getByRole('button',{name:'View Memories'}).waitFor({state:'hidden'});await button('Archive').click();await expectVisible(button('Restore'));await shot('09-archive');ok('Archive removes profile item, adds restore action');
 await button('Restore').click();await button('Back').click();await expectVisible(button('View Memories'));ok('Restore returns highlight to profile');
 await page.goto(copied);await expectVisible(button('Close viewer'));await button('Close viewer').click();ok('Deep link resolves active local highlight');
 await button('Manage Memories').click();await button('Delete highlight').click();await expectVisible(page.getByText('Delete highlight?',{exact:true}));await page.getByRole('dialog').getByRole('button',{name:'Delete',exact:true}).click();await button('View Memories').waitFor({state:'hidden'});await button('New highlight').click();await expectVisible(button('Select Golden hour'));await expectVisible(button('Select Mountain escape'));ok('Delete removes collection, preserves story archive');
 for(const width of [320,390,500]){await page.setViewportSize({width,height:780});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}ok('No horizontal overflow at 320/390/500 px');
 assert.deepEqual(errors,[]);ok('No uncaught browser errors');
 console.log('BROWSER FLOW PASS: '+n);
} finally{await browser.close();}
