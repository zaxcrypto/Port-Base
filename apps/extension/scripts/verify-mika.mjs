// Local-only Chromium exercise. Copies dist, replaces the worker and serves a synthetic host.
import { createRequire } from "node:module";
import { mkdtemp, rm, cp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const require = createRequire(path.resolve("../web/package.json"));
const { chromium } = require("@playwright/test");
const out = process.env.MIKA_OUT || await mkdtemp(path.join(tmpdir(), "mika-review-"));
await mkdir(out,{recursive:true});
const root = await mkdtemp(path.join(tmpdir(),"mika-browser-"));
const dist = path.join(root,"dist");
await cp("dist",dist,{recursive:true});
await writeFile(path.join(dist,"background.js"),`
globalThis.actions = [];
chrome.runtime.onMessage.addListener((m,s,reply)=>{
  actions.push(m.type + (m.action || ""));
  reply({});
});
`);
// Only the temporary build exposes shadow trees to assertions. No production debug hooks.
const file = path.join(dist,"content.js");
await writeFile(file, `document.addEventListener("mock-hide",()=>{Object.defineProperty(document,"hidden",{value:true,configurable:true});document.dispatchEvent(new Event("visibilitychange"))});\ndocument.addEventListener("mock-show",()=>{delete document.hidden;document.dispatchEvent(new Event("visibilitychange"))});\nconst originalAttach=Element.prototype.attachShadow;
Element.prototype.attachShadow=function(o){return originalAttach.call(this,{...o,mode:"open"})};
` + await readFile(file,"utf8"));
const context = await chromium.launchPersistentContext(path.join(root,"profile"),{
  channel:"chromium",headless:true,viewport:{width:840,height:520},
  deviceScaleFactor:Number(process.env.DPR||1),
  args:["--disable-extensions-except="+dist,"--load-extension="+dist,"--no-first-run"],
  ...(process.env.MOVIE?{recordVideo:{dir:out,size:{width:840,height:520}}}:{})
});
const page=context.pages()[0];
const wait = ms=>page.waitForTimeout(ms);
page.on("pageerror", e=>console.error(e.message));
page.on("console",m=>{if(m.type()==="error") console.log(m.text().slice(0,150))});
page.setDefaultTimeout(12000);
const snap = name=>page.screenshot({path:path.join(out,name+".png")});
try{
const worker=context.serviceWorkers()[0]||await context.waitForEvent("serviceworker");
const store=patch=>worker.evaluate(p=>chrome.storage.local.set(p),patch);
await store({fazerMikaV5:true,floating:{spot:{side:"right",y:.59}}});
await context.route(/^https?:/,route=>route.fulfill({contentType:"text/html",body:`<!doctype html><style>
body{margin:0;background:#f4f6fc;color:#192039;font-family:Arial,sans-serif}
header{margin:32px 42px;font-size:17px;letter-spacing:-.4px;font-weight:bold}
header span{font-size:11px;letter-spacing:2px;color:#69738c;margin-left:12px}
main{margin:32px 42px;font-weight:700;font-size:32px;letter-spacing:-1.5px}
img{filter:sepia(1)}button{color:orange}
</style><header>Fazer <span>MIKA V5 / PREVIEW</span></header><main></main>`}));
await page.goto("https://www.youtube.com/");
const host=page.locator('[data-dots-pay="wallet"]');
const orb=host.locator("button");
const pill=page.locator(".notify-pill[data-layout=call]");
await orb.waitFor();
const caption=text=>page.locator("main").evaluate((el,s)=>el.textContent=s,text);
const send=msg=>worker.evaluate(async m=>{
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  return chrome.tabs.sendMessage(tab.id,m);
},msg);
let id="demo-1";
let start=null;
const call=(phase,extra={})=>send({type:"fazer/call-state",state:phase?{
  phase,callId:id,peerName:"Asha",peerHandle:"@asha",peerAvatar:null,
  startedAtMs:start,muted:false,ringStartedAtMs:Date.now(),...extra}:null});
const receipt={id:"demo-receipt",title:"USDC Received",summary:"USDC received",body:"Received 5 USDC",amount:"5",assetSymbol:"USDC",category:"payment",type:"payment",url:"/activity",createdAt:new Date().toISOString()};
const notify=(...items)=>send({type:"fazer/orb-notify",items});
const pose=()=>orb.getAttribute("data-mika");
await wait(650);
const actions=()=>worker.evaluate(()=>globalThis.actions);
const drag=async left=>{
  const box=await orb.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(left?86:754,326,{steps:44});
  await page.mouse.up();
  await page.mouse.move(398,480);
  await wait(450);
  assert.equal(await orb.locator(".mika").evaluate(el=>el.hasAttribute("data-flip")),!left);
};
const dark=async enabled=>{
  await page.evaluate(d=>{
    document.body.style.background=d?"#171921":"#f4f6fc";
    document.body.style.color=d?"#f5f7ff":"#192039";
  },enabled);
};
const phase=()=>pill.getAttribute("data-phase");
const still=async(name,ms=500)=>{await wait(ms);await snap(name)};
const labels=async s=>{await caption(s);await wait(160)};
if(process.env.MOVIE) {
  await labels("01   Idle");
  await still("idle",2500);
  await labels("02   Hover");
  await orb.hover();
  await still("hover",500);
  await wait(700);
  await labels("03   Dock left");
  await drag(true);
  await snap("left");
  await labels("04   Dock right");
  await drag(false);
  await labels("05   Rest after 10 seconds");
  await wait(10100);
  assert.equal(await pose(),"sleep");
  await still("sleep",850);
  await labels("06   Incoming call");
  await call("incoming");
  await still("ring",1400);
  assert.equal(await pose(),"ring");
  await pill.locator(".notify-action-accept").click();
  await labels("07   Secure connection");
  await still("phone");
  assert.equal(await phase(),"connecting");
  await call("encrypting");await wait(650);
  start=Date.now();
  await call("active");
  await labels("08   On call");
  await still("active",1700);
  await pill.locator(".notify-action-mute").click();
  await call("active",{muted:true});
  await still("mute",830);
  await pill.locator(".notify-action-mute").click();
  await call("active",{reconnecting:true});
  await still("reconnect",890);
  await call("active",{audioLevel:.32});await wait(1150);
  await pill.locator(".notify-action-decline").click();
  await call(null);
  await labels("09   Call ended");
  await page.mouse.move(310,450);
  await still("end");
  await wait(1600);
  await labels("10   Confirmed receipt");
  await notify(receipt);
  await still("receipt",780);
  await wait(1050);
  await labels("11   Theme independence");
  await dark(true);
  await store({sync:{theme:"dark",palette:"red",signedIn:true,networkMode:"mainnet",updatedAt:Date.now()}});
  await wait(2900);
  await snap("dark");
  await dark(false);
  await wait(1000);
  console.log(await actions());
}else {
  const client=await context.newCDPSession(page);
  await client.send("Performance.enable");
  const metrics=async()=>Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map(v=>[v.name,v.value]));
  const sample=async(ms)=>{
    const a=await metrics();
    await wait(ms);
    const b=await metrics();
    return {mainThreadPct: +(100*(b.TaskDuration-a.TaskDuration)/(b.Timestamp-a.Timestamp)).toFixed(2),
      scriptMs: Math.round((b.ScriptDuration-a.ScriptDuration)*1000), layouts:b.LayoutCount-a.LayoutCount};
  };
  const report={browser:context.browser().version(), dpr:await page.evaluate(()=>devicePixelRatio)};
  const art=orb.locator(".mika");
  const dimensions=await art.evaluate(async el=>{
    const i=new Image(); i.src=getComputedStyle(el).backgroundImage.slice(5,-2);await i.decode();
    return [i.naturalWidth,i.naturalHeight];
  });
  report.decodedBytes=dimensions[0]*dimensions[1]*4;
  assert.deepEqual(dimensions,[704,9216]);
  const center = async () => {
    const box = await orb.locator(".orb").boundingBox();
    return { x: box.x + box.width/2, y: box.y - box.height };
  };
  const point = await center();
  await snap("quality");
  const beforeTap = (await actions()).length;
  const requests = [];
  const record = request => requests.push(request.url());
  context.on("request", record);
  await page.mouse.click(point.x, point.y);
  await wait(480);
  assert.equal(await orb.getAttribute("data-kiss"), "");
  await snap("kiss");
  await wait(850);
  context.off("request", record);
  assert.deepEqual(requests, []);
  assert.equal((await actions()).length, beforeTap);
  assert.equal(await orb.getAttribute("data-kiss"), null);
  await page.mouse.move(point.x,point.y);
  await page.mouse.down();
  await wait(550);
  await page.mouse.move(92,230,{steps:20});
  await page.mouse.up();
  await wait(500);
  assert.equal(await orb.getAttribute("data-kiss"), null);
  assert((await center()).x < 200);
  assert.equal((await actions()).length, beforeTap);
  await drag(false);
  console.log("Mika body click, zero requests, long press and drag passed");
  const touch = async (type, point) => client.send("Input.dispatchTouchEvent", {
    type, touchPoints: point ? [point] : [],
  });
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const finger = await center();
  await touch("touchStart", finger);
  await touch("touchEnd");
  await wait(200);
  assert.equal(await orb.getAttribute("data-kiss"), "");
  await wait(1100);
  await touch("touchStart", finger);
  await wait(580);
  await touch("touchMove", {x:100,y:240});
  await touch("touchEnd");
  await wait(460);
  assert((await center()).x < 200);
  assert.equal(await orb.getAttribute("data-kiss"), null);
  assert.equal((await actions()).length, beforeTap);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled:false });
  await drag(false);
  const controls=async()=>{
    assert.equal(await pill.count(),1);
    for(const control of await pill.locator(".notify-action:visible").all()){
      const b=await control.boundingBox();
      const vp=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
      assert(b.width>=43.95 && b.height>=43.95 && b.x>=0 && b.x+b.width<=vp.width+.1 &&
        b.y>=0 && b.y+b.height<=vp.height+.1,JSON.stringify(b));
    }
  };
  await page.emulateMedia({reducedMotion:"reduce"});
  // The call progress indicator animates independently. Compare only the character.
  const sprite=async()=>{
    const box=await orb.locator(".orb").boundingBox();
    const x=Math.floor(box.x-box.width*.75);
    return page.screenshot({clip:{x,y:Math.floor(box.y-box.height*2.8),width:840-x,height:Math.ceil(box.height*4.3)}});
  };
  id="fixed-pose";await call("connecting");await wait(750);
  const baseline=await sprite();
  for(const theme of ["light","dark"]) for(const palette of ["base-blue","blue","cyan","purple","mono","brown","green","red"]){
    await store({sync:{theme,palette,signedIn:true,networkMode:"mainnet",updatedAt:Date.now()}});
    await wait(90);
    const current = await sprite();
    if (!current.equals(baseline)) {
      // Chromium's filtered sprite sampling can round a channel by one on HiDPI.
      const matches = await page.evaluate(async urls => {
        const [a,b] = await Promise.all(urls.map(async url => {
          const image = new Image();
          image.src = url;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image,0,0);
          return ctx.getImageData(0,0,image.width,image.height).data;
        }));
        return a.length === b.length && a.every((value,i) => Math.abs(value-b[i]) <= 1);
      }, [baseline,current].map(png => "data:image/png;base64," + png.toString("base64")));
      assert(matches,palette);
    }
  }
  report.themeChecks=16;
  await call(null);await wait(2100);id="demo-1";
  assert.equal(await art.evaluate(el=>el.getAnimations().length),0);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await orb.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await wait(150);
  await page.mouse.move(10,10);
  await orb.evaluate(el=>el.blur());
  await call("incoming",{peerName:"Very long synthetic caller name for small screens"});
  await wait(450);
  await controls();
  const ringing = await center();
  await page.mouse.click(ringing.x,ringing.y);
  assert.equal(await pose(),"ring");
  assert.equal(await orb.getAttribute("data-kiss"),null);
  await pill.locator(".notify-action-accept").focus();
  await page.keyboard.press("Enter");
  for(let attempt=0;attempt<40 && !(await actions()).includes("fazer/orb-accept-call");attempt++)await wait(100);
  assert.equal(await phase(),"connecting");
  assert.equal((await actions()).filter(s=>s==="fazer/orb-accept-call").length,1);
  start=Date.now()-82000;
  await call("active");
  await wait(360);
  await drag(true);
  assert.equal(await phase(),"active");
  await controls();
  await still("active-left");
  await notify(receipt,...Array.from({length:4},(_,i)=>({...receipt,type:"message",category:"chat",title:"Message",id:"m"+i,body:"Hello",summary:"Message"})));
  assert.equal(await pose(),"headset");
  await snap("stack");
  await call(null);
  start=null;
  id="replacement";
  await call("incoming");
  await wait(1900);
  assert.equal(await phase(),"incoming");
  await pill.locator(".notify-action-decline").click();
  await wait(150);
  assert.equal(await phase(),"ended");
  assert.equal((await actions()).filter(s=>s==="fazer/orb-decline-call").length,1);
  id="expired";
  await call("incoming",{ringStartedAtMs:Date.now()-46000});
  assert.notEqual(await phase(),"incoming");
  await wait(2800);
  await notify(receipt);
  assert.notEqual(await pose(),"receipt");
  await wait(100);
  await drag(false);
  await page.reload();
  await orb.waitFor();
  await wait(400);
  const other=await context.newPage();
  await other.goto("https://www.youtube.com/watch");
  await other.bringToFront();
  await wait(400);
  report.hidden=await page.evaluate(()=>document.hidden);
  report.hiddenAnimations=await page.evaluate(()=>document.querySelector('[data-dots-pay="wallet"]').shadowRoot.querySelector(".mika").getAnimations().length);
  console.log("hidden",report.hidden,report.hiddenAnimations);
  if(report.hidden)assert.equal(report.hiddenAnimations,0);
  else {
    // Headless Chromium can keep every page visible. Test the hidden signal explicitly.
    await page.evaluate(()=>document.dispatchEvent(new Event("mock-hide")));
    assert.equal(await art.evaluate(el=>el.getAnimations().length),0);
    await page.evaluate(()=>document.dispatchEvent(new Event("mock-show")));
    report.simulatedHide=true;
  }
  await other.close();await page.bringToFront();
  await wait(160);
  await store({fazerMikaV5:false});
  await wait(400);
  assert.equal(await pose(),null);
  await orb.click(); await orb.evaluate(el=>el.blur());
  await wait(150);
  await store({fazerMikaV5:true});
  await wait(450);
  assert.equal(await pose(),"idle");
  await page.mouse.move(10,20);
  const imageSet=async(bg)=>{
    await page.evaluate(color=>document.body.style.background=color,bg==="white"?"white":"#20232a");
    await page.emulateMedia({reducedMotion:"reduce"});
    await wait(220);
    const shot=async name=>{
      await wait(280);
      await page.screenshot({clip:{x:300,y:90,width:540,height:360},path:path.join(out,bg+"-"+name+"-"+report.dpr+".png")});
    };
    await orb.hover();await page.mouse.move(20,10);await wait(1400);
    assert.equal(await pose(),"idle");await shot("idle");
    await orb.hover();await shot("hover");await page.mouse.move(20,10);
    id=bg;
    await call("incoming",{peerAvatar:"astro-bot"});await shot("incoming-pill");
    await call("outgoing");await shot("incoming");
    start=Date.now()-70000;
    await call("active",{audioLevel:.22,peerAvatar:"astro-bot"});await shot("active-pill");
    await call(null);start=null;await wait(1800);
    await notify({...receipt,id:bg});await shot("received");
    await page.waitForFunction(()=>document.querySelector('[data-dots-pay="wallet"]').shadowRoot.querySelector("button").dataset.mika==="sleep",null,{timeout:14500});await shot("sleep");
    await page.emulateMedia({reducedMotion:"no-preference"});
  };
  console.log("recording stills");await imageSet("white");
  report.sleep=await sample(2100);
  await imageSet("charcoal");
  await orb.hover();await page.mouse.move(100,120);await wait(1400);
  report.idle=await sample(3100);
  await dark(false);
  const zoom=async factor=>worker.evaluate(async f=>{
    const [t]=await chrome.tabs.query({active:true,currentWindow:true});await chrome.tabs.setZoom(t.id,f);
  },factor);
  for(const factor of [.8,1,1.25,1.5,2]){
    await zoom(factor);await wait(380);
    id="zoom"+factor;
    await call("incoming");await wait(340);await controls();
    start=Date.now()-1000;await call("active");await wait(350);await controls();
    await call(null);start=null;
  }
  await zoom(1);
  for (const width of [320,360,400,840]){
    await page.setViewportSize({width,height:520});
    id="width"+width;
    await call("incoming");await wait(600);await controls();await snap("width"+width);
    start=Date.now()-9000;await call("active");await wait(400);await controls();await call(null);start=null;
  }
  await wait(2000);
  await client.send("HeapProfiler.collectGarbage");
  const before=await metrics();
  const trace=[];
  for(let i=0;i<50;i++){
    id="cycle"+i;start=null;
    await call("incoming");
    await call("connecting");
    start=Date.now()-10000;
    await call("active",{audioLevel:.22});
    await call(null);
    if(i%5===0)trace.push(await metrics());
  }
  await wait(1950);
  await client.send("HeapProfiler.collectGarbage");
  const after=await metrics();
  report.listeners=[before.JSEventListeners,after.JSEventListeners];
  report.heap=[before.JSHeapUsedSize,after.JSHeapUsedSize];
  report.nodes=[before.Nodes,after.Nodes];
  await writeFile(path.join(out,"trace-"+report.dpr+".json"),JSON.stringify(trace));
  console.log(report);
  await writeFile(path.join(out,"report-"+report.dpr+".json"),JSON.stringify(report,null,2));
  assert(after.JSEventListeners<=before.JSEventListeners+2);
}}finally{await context.close();await rm(root,{recursive:true,force:true,maxRetries:4});if(process.env.MOVIE)console.log(await page.video().path())}
