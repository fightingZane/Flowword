import { spawn, execFile } from 'node:child_process';
import { chromium } from 'playwright';
import { get } from 'node:http';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const port=18473;const env={...process.env,FLOWWORD_DESKTOP_DATA:resolve('.local/portable-smoke-'+Date.now()),NO_PROXY:'127.0.0.1,localhost'};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(resolve('desktop/release/FlowWord-0.10.2-desktop-preview.exe'),['--remote-debugging-port='+port],{env,windowsHide:true,stdio:'ignore'});child.unref();
let browser;let browserPid;
try{
  let metadata;
  for(let i=0;i<200;i++){try{metadata=await new Promise((done,reject)=>get('http://127.0.0.1:'+port+'/json/version',(response)=>{let body='';response.on('data',(part)=>body+=part);response.on('end',()=>done(JSON.parse(body)));}).on('error',reject));break;}catch{await new Promise((done)=>setTimeout(done,100));}}
  assert.ok(metadata,'便携包未在20秒内启动调试端口');browser=await chromium.connectOverCDP(metadata.webSocketDebuggerUrl,{timeout:10000});
  const protocol=await browser.newBrowserCDPSession();const processes=await protocol.send('SystemInfo.getProcessInfo');browserPid=processes.processInfo.find((item)=>item.type==='browser')?.id;
  const context=browser.contexts()[0];let home;
  for(let i=0;i<100;i++){home=context.pages().find((page)=>page.url().includes('mode=home'));if(home)break;await new Promise((done)=>setTimeout(done,100));}
  assert.ok(home);await home.getByPlaceholder('查找单词或词组').waitFor();
  const entry=await home.evaluate(()=>window.flowwordDesktop.invoke('dictionary','resilient'));assert.match(entry.translation,/[\u3400-\u9fff]/);
  await home.getByPlaceholder('查找单词或词组').fill('resilient');await home.getByRole('button',{name:'查词',exact:true}).click();await home.locator('.meaning').filter({hasText:'弹回'}).waitFor();
  const text=await home.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=650;canvas.height=140;const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,650,140);ctx.fillStyle='black';ctx.font='44px Arial';ctx.fillText('Portable learning works',20,80);return window.flowwordDesktop.invoke('ocr',canvas.toDataURL());});assert.match(text,/Portable learning works/i);
  await writeFile('test-results/desktop-portable-smoke.json',JSON.stringify({cases:['便携EXE实际解压启动独立窗口','便携EXE实际读取本地词典并展示释义','便携EXE实际执行随包OCR'],limits:['通过浏览器调试端口控制便携启动器创建的界面，20项完整场景另在打包后FlowWord.exe执行']},null,2));console.log('PASS portable smoke 3');
}finally{await browser?.close();if(Number.isInteger(browserPid)&&browserPid>0)await new Promise((done)=>execFile('taskkill',['/PID',String(browserPid),'/T','/F'],{windowsHide:true},()=>done()));if(child.exitCode===null)child.kill();}
