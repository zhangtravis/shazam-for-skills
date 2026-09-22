const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }));
const file = path.join(__dirname, 'real-footage-browser.html');
test('real frames load; phase selection, enlargement, recovery, and phone layout work', async () => {
 const browser = await chromium.launch({ headless: true });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto('file://' + file);
  const root=page.locator('#real-results');
  assert.equal(await root.locator('.focus-ring').count(),2);
  await root.getByRole('checkbox',{name:'Show pose'}).uncheck();
  assert.equal(await root.locator('.pose-overlay:visible').count(),0);
  await root.getByRole('button',{name:'Load',exact:true}).click();
  assert.equal(await root.locator('.pose-overlay:visible').count(),0);
  await root.getByRole('checkbox',{name:'Show pose'}).check();
  assert.equal(await root.locator('.pose-overlay:visible').count(),2);
  assert.equal(await root.locator('.focus-ring').count(),0);
  for(const phase of ['Setup','Load','Contact','Finish']) {
   await root.getByRole('button',{name:phase,exact:true}).click();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('.photo')).every(img=>img.complete&&img.naturalWidth>0));
   assert.equal(await root.locator('.frame:visible').count(),2);
   assert.match(await root.locator('.focus-label').innerText(),new RegExp(phase));
   await page.screenshot({path:path.join(__dirname,`real-frames/preview-${phase.toLowerCase()}.png`),fullPage:true});
  }
  await root.getByRole('button',{name:'Enlarge your frame'}).click();
  assert.equal(await root.locator('.frame:visible').count(),1);
  await root.getByRole('button',{name:'Contact',exact:true}).click();
  assert.equal(await root.locator('.focus-ring:visible').count(),1);
  await page.screenshot({path:path.join(__dirname,'real-frames/preview-enlarged-pose.png'),fullPage:true});
  await root.getByRole('button',{name:'Back to comparison'}).click();
  assert.equal(await root.locator('.frame:visible').count(),2);
  assert.equal(await root.getByRole('button',{name:'Contact',exact:true}).getAttribute('aria-pressed'),'true');
  await root.getByRole('button',{name:'Enlarge reference frame'}).click();
  assert.equal(await root.locator('.reference').isVisible(),true);
  await root.getByRole('button',{name:'Back to comparison'}).click();
  await root.locator('summary').click();assert.equal(await root.locator('.explanation').isVisible(),true);
  await root.locator('summary').click();
  await root.locator('.primary').click();assert.equal(await root.locator('.capture-note').isVisible(),true);
  await root.locator('.primary').click();
  for(const width of [320,390,736]) {
   await page.setViewportSize({width,height:1000});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,`overflow at ${width}`);
  }
  await page.setViewportSize({width:390,height:900});
  await page.screenshot({path:path.join(__dirname,'real-footage-preview.png'),fullPage:true});
  await root.locator('.photo').first().evaluate(img=>img.dispatchEvent(new Event('error')));
  assert.equal(await root.locator('.photo-failure').first().isVisible(),true);
  assert.equal(await root.locator('.pose-overlay').first().isVisible(),false);
  await root.getByRole('button',{name:'Setup',exact:true}).click();
  assert.equal(await root.locator('.photo-failure').first().isVisible(),false);
  assert.deepEqual(errors,[]);
 } finally {await browser.close();}
});
test('source mapping has all phases, finite proportional crops, and unique stills',()=>{
 const assets=JSON.parse(fs.readFileSync(path.join(__dirname,'real-frame-data.json'),'utf8'));
 assert.equal(assets.length,4);
 const images=new Set();
 for(const pair of assets){assert.equal(pair.length,2);for(const asset of pair){
  assert.equal(asset.image.startsWith('data:image/jpeg;base64,'),true);
  images.add(asset.image);
  for(const key of ['width','height','left','top'])assert.equal(Number.isFinite(asset.style[key]),true);
  assert.ok(asset.crop.width>0&&asset.crop.height>0);
 }}
 assert.equal(images.size,8);
});
