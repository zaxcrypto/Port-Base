import { test, expect } from "@playwright/test";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// Mount the production receipt component and storage hooks with no session or provider.
test("pending receipt survives 202, 503, reload, account and network switches @phone", async ({page})=>{
  const {build} = createRequire(resolve("../extension/package.json"))("esbuild") as typeof import("../../extension/node_modules/esbuild");
  const bundle = await build({
    plugins:[{name:"font",setup(b){
      b.onResolve({filter:/^next\/font\/google$/},()=>({path:"font",namespace:"font"}));
      b.onLoad({filter:/.*/,namespace:"font"},()=>({contents:"export const Quicksand=()=>({className:'font'})"}));
    }}],
    stdin:{contents:`
      import {createRoot} from "react-dom/client";
      import {BaseSubmission,rememberBase,useBaseSubmission} from "./src/components/base-submission";
      import {setActiveUserIdInternal as user} from "./src/lib/active-user";
      import {writeNetworkMode as mode} from "./src/lib/network-mode-client";
      user("a");
      function App(){
        const key=useBaseSubmission("swap");
        return <><button onClick={()=>rememberBase("swap","a",{idempotencyKey:crypto.randomUUID(),stage:"leg2"})}>Seed</button>
          <button onClick={()=>user("b")}>User B</button><button onClick={()=>user("a")}>User A</button>
          <button onClick={()=>mode("testnet")}>Arc</button><button onClick={()=>mode("mainnet")}>Base mode</button>
          {key?<BaseSubmission kind="swap" idempotencyKey={key} onClose={()=>{}}/>:<div>Ready</div>}</>
      }
      createRoot(document.getElementById("app")).render(<App/>);
    `,resolveDir:process.cwd(),loader:"tsx"},
    bundle:true,write:false,platform:"browser",jsx:"automatic",tsconfig:"tsconfig.json",
    define:{"process.env.NODE_ENV":'"production"',"process.env.NEXT_PUBLIC_DEFAULT_NETWORK_MODE":'"mainnet"',"process.env":"{}"},
  });
  const keys:string[]=[];
  let release!:()=>void;
  const delayed=new Promise<void>(r=>{release=r;});
  await page.route("**/*",async route=>{
    if(route.request().url().endsWith("/confirmation")){
      keys.push(route.request().postDataJSON().idempotencyKey);
      const status=[202,503,200,200][keys.length-1];
      if(keys.length===3)await delayed;
      return route.fulfill({status,json:{status:status===200?"confirmed":"pending_confirmation"}});
    }
    return route.fulfill({contentType:"text/html",body:'<div id="app"></div>'});
  });
  const boot=async()=>{await page.goto("https://local.test/");await page.addScriptTag({content:bundle.outputFiles[0].text});};
  const click=(name:string)=>page.getByText(name,{exact:true}).click();
  const pending=page.locator("[data-receipt-status=pending]");
  await boot();await click("Seed");await expect(pending).toBeVisible();
  await boot();await expect(pending).toBeVisible();
  await click("User B");await expect(pending).toHaveCount(0);
  await click("User A");await expect(pending).toBeVisible();
  for(const count of [1,2]){
    await click("Check status");
    await expect.poll(()=>keys.length).toBe(count);
    await expect(page.getByText("Check status",{exact:true})).toBeVisible();
    await expect(pending).toBeVisible();
  }
  await click("Check status");
  await expect.poll(()=>keys.length).toBe(3);
  await click("Arc");await expect(pending).toHaveCount(0);
  const finished=page.waitForEvent("requestfinished",req=>req.url().endsWith("/confirmation"));
  release();await finished;
  await click("Base mode");await expect(pending).toBeVisible();
  await click("Check status");await expect(pending).toHaveCount(0);
  expect(keys).toHaveLength(4);
  expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(new Set(keys).size).toBe(1);
});
