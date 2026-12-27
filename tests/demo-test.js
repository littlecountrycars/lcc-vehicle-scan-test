/* Demo-truck test for every mode. Runs on every push and pull request (GitHub Actions), and locally:
     npm i playwright && npx playwright install chromium   (once)
     node tests/demo-test.js
   Checks: connecting reads the vehicle by itself; each option (Read codes, Check-In, Auction, Trade) shows its
   own steps, idles, drives and shows its result; saved scans open a summary; Auction and Trade never call monday.com;
   mode 04 (clear codes) is sent only from Read codes after Clear codes is confirmed (test copy), never from Auction or Trade; old Check-In/Acquisition data carries over; Auction shows its stage
   bar and Auction checks (tests/deep-checks-test.js covers the misfire and transmission logic); a camshaft code is
   Walk away in Auction only and a SuperCab takes its own line off the max bid. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  // Also serve the app under /lcc-vehicle-scan-test/ to check the test copy keeps its own data
  let p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/lcc-vehicle-scan-test\//, '/'); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
const SHOTS = process.env.SHOTS || '';
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

async function runMode(browser, base, mode) {
  console.log('\n' + mode);
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const monday = [], errors = [];
  await page.route('https://api.monday.com/**', (r) => { monday.push(r.request().url()); r.abort(); });
  await page.route(/nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('pageerror', (e) => errors.push(e.message));
  // Record every command the app sends to the (demo) scanner
  await page.addInitScript(() => {
    window.__sent = [];
    const wait = setInterval(() => {
      if (!window.OBD) return; clearInterval(wait);
      const w = window.OBD.DemoTransport.prototype.write;
      window.OBD.DemoTransport.prototype.write = function (s) { window.__sent.push(String(s).trim().toUpperCase().replace(/\s+/g, '')); return w.call(this, s); };
    }, 5);
  });
  // Trade opens from its home-screen shortcut (?mode=trade); the others pick from the list after the read
  const viaLink = mode === 'trade';
  await page.goto(base + (viaLink ? '?mode=trade' : ''));
  ok(await page.isVisible('#splash'), 'loading screen shows');
  await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
  ok(true, 'loading screen goes away by itself');
  ok((await page.textContent('#modeTitle')) === 'Vehicle Scan' && await page.isVisible('#connectBtn'), 'start screen: Connect scanner, no mode picked yet');
  ok(!(await page.isVisible('#pickCard')), 'nothing to pick before a vehicle is read');
  await page.click('#demoBtn');
  await page.waitForSelector('#connPill.demo');
  if (!viaLink) await page.waitForSelector('#pickCard:not(.hidden)', { timeout: 90000 });
  else await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  ok(true, 'vehicle read by itself after connecting');
  ok(/1FTEW1EP4JFD00042/.test(await page.textContent('#vehFacts')), 'VIN shown in the vehicle card');
  ok((await page.inputValue('#miles')) !== '', 'miles filled from the truck');
  ok(await page.$eval('#connectCard', (e) => e.classList.contains('slim')), 'scanner card shrinks to one line once the vehicle is read');
  if (!viaLink) {
    ok((await page.$$('#pickList button')).length === 4, 'four options: Read codes, Check-In, Auction, Trade');
    await page.click('#pick-' + mode);
  } else ok(true, 'home-screen shortcut went straight to Trade');
  await page.waitForSelector('#resultCard:not(.hidden)');
  ok(!/Vehicle Scan/.test(await page.textContent('#modeTitle')), 'opens in ' + mode + ': ' + await page.textContent('#modeTitle'));
  ok(await page.isVisible('#vehLine') && (await page.textContent('#vehLine')).length > 3, 'vehicle line at the top: ' + await page.textContent('#vehLine'));
  if (mode === 'auction' || mode === 'trade') {
    const fnd = await page.textContent('#findings');
    if (mode === 'auction') {
      const lines = await page.textContent('#codeLines');
      ok(await page.isVisible('#codeLines') && /P0303/.test(lines) && /P0420/.test(lines) && /\$/.test(lines), 'Auction: codes in view, one line each with a rough cost: ' + lines.replace(/\s+/g, ' ').slice(0, 90));
      ok(!(await page.$$eval('#codeLines a, #findings a', (l) => l.length)), 'Auction: no parts-store links');
    }
    else ok(/P0420 \u2014/.test(fnd) && (await page.$$eval('#findings a', (l) => l.length)) > 0, 'Trade still lists every code with parts links');
  }
  if (mode === 'checkin' || mode === 'codes') ok((await page.inputValue('#stock')).length === 6, 'Stock # = last 6 of VIN: ' + await page.inputValue('#stock'));
  else ok((await page.inputValue('#stock')) === '', 'lane/deal # left for the user');

  if (mode === 'codes') {
    ok(!(await page.isVisible('#idleCard')) && !(await page.isVisible('#driveCard')) && !(await page.isVisible('#estBox')), 'Read codes: no battery/idle, drive or estimate');
    ok(await page.isVisible('#shareBtn'), 'Read codes: share button shown');
    // Clear codes (test copy): nothing is sent until the second tap
    ok(await page.isVisible('#clearBtn'), 'Read codes: Clear codes button shown');
    await page.click('#clearBtn');
    ok(await page.isVisible('#clearAsk'), 'Clear codes asks first');
    await page.click('#clearNo');
    ok(!(await page.evaluate(() => window.__sent.includes('04'))), 'Cancel sends nothing');
    await page.click('#clearBtn'); await page.click('#clearYes');
    await page.waitForSelector('#clearMsg:not(.hidden)', { timeout: 20000 });
    const cm = await page.textContent('#clearMsg');
    ok(/Codes cleared/.test(cm), 'Yes clears the codes: ' + cm);
    ok(await page.evaluate(() => window.__sent.filter((c) => c === '04').length === 1), 'mode 04 sent exactly once, after confirming');
    ok(/No trouble codes/.test(await page.textContent('#verdict')), 'codes read back empty: ' + await page.textContent('#verdict'));
  } else {
    ok(await page.isVisible('#idleCard') && await page.isVisible('#driveCard'), 'battery/idle and drive steps shown');
  }
  if (mode === 'auction' || mode === 'trade') {
    ok(await page.isVisible('#callCard'), 'the call shown right after picking');
    ok(/15-second/.test(await page.textContent('#idleBtn')), 'quick 15-second idle check');
    if (mode === 'auction') {
      ok(!(await page.isVisible('#connectCard')) && !(await page.isVisible('#findings')) && await page.isVisible('#salePrice'), 'compact: scanner card and readings folded away, sale price in the call card');
      ok(await page.isVisible('#healthMore summary'), 'compact: readings one tap away: ' + await page.textContent('#healthMore summary'));
      ok(await page.isVisible('#callFees'), 'fees reminder shows while buyer fee + transport is $0');
      ok(await page.isVisible('#sayBtn') && (await page.getAttribute('#sayBtn', 'aria-pressed')) === 'false', 'read-out button shown, off to start');
      await page.click('#sayBtn'); ok((await page.getAttribute('#sayBtn', 'aria-pressed')) === 'true', 'read-out turns on with one tap');
      await page.click('#sayBtn'); ok((await page.getAttribute('#sayBtn', 'aria-pressed')) === 'false', 'and off again');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');
      await page.setInputFiles('#photoIn', { name: 'run-sheet.png', mimeType: 'image/png', buffer: png });
      await page.waitForSelector('#callPhoto:not(.hidden)', { timeout: 5000 }).catch(() => {});
      ok(await page.isVisible('#callPhoto'), 'run-sheet photo saved and shown in the call card');
    } else ok(await page.isVisible('#findings') && !(await page.isVisible('#sayBtn')) && !(await page.isVisible('#callFees')) && !(await page.isVisible('#photoBtn')), 'Trade: long layout unchanged, no Auction extras');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, mode + '-1-picked.png') });
    await page.click('#idleBtn');
    await page.waitForSelector('#idleResult:not(.hidden)', { timeout: 60000 });
    ok(/Active misfire on cylinder 3/.test(await page.textContent('#idleFindings')), 'active misfire found on the demo truck, cylinder 3');
    ok(!(await page.$$eval('#flags li.hard', (l) => l.some((x) => /misfire/i.test(x.textContent)))), 'a misfire is not a hard red flag (not a ' + (mode === 'trade' ? 'Wholesale only' : 'Walk away') + ' by itself)');
    if (SHOTS) { await page.locator('#idleCard').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, mode + '-2-idle.png') }); }
    if (mode === 'auction') {
      ok(await page.isVisible('#stageBar') && /Ready for lane drive/i.test(await page.textContent('#stageText')), 'big status at the bottom after the idle: ' + await page.textContent('#stageText'));
      ok(await page.isVisible('#checksBox') && !(await page.isVisible('#checksCard')) && (await page.textContent('#checksBoxTitle')) === 'Auction checks', 'Auction checks shown in the call card at the top');
    } else ok(!(await page.isVisible('#stageBar')) && !(await page.isVisible('#checksCard')) && !(await page.isVisible('#checksBox')), 'Trade: no stage bar, no deep checks');
  }
  if (mode !== 'codes') {
  await page.click('#driveBtn');
  await page.waitForTimeout(14000);
  await page.click('#driveEnd');
  await page.waitForSelector('#driveResult:not(.hidden)', { timeout: 30000 });
  ok(true, 'drive recorded: ' + (await page.textContent('#driveVerdict')).trim());
  if (mode === 'checkin') {
    ok(await page.isVisible('#feltBox'), 'shift blip asks whether it felt like it slipped');
    await page.click('#feltNo');
    ok(/no slip felt/i.test(await page.textContent('#driveFindings')), 'answering No marks it fine: ' + (await page.textContent('#driveVerdict')).trim());
    ok(await page.isVisible('#checksCard') && (await page.textContent('#checksTitle')) === 'Engine & transmission checks', 'Check-In shows the same deep checks as Auction');
    ok(/Done/i.test(await page.textContent('#stageText')), 'Check-In status after the drive: ' + await page.textContent('#stageText'));
  }
  ok((await page.textContent('#estTotal')) !== '', 'estimate total ' + await page.textContent('#estTotal'));
  if (mode === 'auction') {
    if (SHOTS) { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(SHOTS, mode + '-3-done.png') }); }
    const checks = await page.textContent('#checksList');
    ok(/cylinder 3/.test(checks), 'Auction checks name the misfiring cylinder: ' + ((checks.match(/[^.]*cylinder 3[^.(]*/) || [''])[0]).trim());
    ok(!/Suspected dead cylinder/.test(checks), 'demo misfire (worse under load) is not called a dead cylinder');
    ok(/Done/i.test(await page.textContent('#stageText')), 'status after the drive: ' + await page.textContent('#stageText'));
  }
  }

  if (mode === 'checkin') {
    ok(await page.isVisible('#sendBtn'), 'Send to monday.com shown');
    ok(!(await page.isVisible('#callCard')), 'no bid/offer card');
    ok(/Practice scan/.test(await page.textContent('#matchBox')), 'demo scan does not post to monday.com');
  } else if (mode === 'codes') {
    ok(!(await page.isVisible('#sendBtn')) && !(await page.isVisible('#callCard')), 'no monday.com button, no bid/offer');
  } else {
    ok(!(await page.isVisible('#sendBtn')), 'no monday.com button');
    await page.fill('#salePrice', '30000');
    if (mode === 'trade') await page.fill('#payoff', '20000');
    await page.waitForTimeout(200);
    const amt = await page.textContent('#callBidAmt');
    ok(/\$|None/.test(amt), (mode === 'trade' ? 'trade offer ' : 'max bid ') + amt + ' (' + (await page.textContent('#callWord')) + ')');
    if (mode === 'trade') {
      ok(await page.isVisible('#callEquity'), 'payoff/equity shown: ' + await page.textContent('#callEquity'));
      ok(await page.isVisible('#custBtn'), 'customer copy button shown');
    } else ok(!(await page.isVisible('#custBtn')), 'no customer copy button');
  }
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, mode + '.png'), fullPage: true });
  if (mode === 'auction' || mode === 'trade') {
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    ok(true, 'page length after the drive: ' + h + ' px (' + (h / 900).toFixed(1) + ' phone screens)');
    const parts = await page.evaluate(() => [...document.querySelectorAll('header, main > section')].filter((e) => e.offsetHeight).map((e) => (e.id || e.tagName) + ' ' + e.offsetHeight).join(', '));
    console.log('       parts: ' + parts);
    if (mode === 'auction') ok(h < 3500, 'Auction (compact) is under 4 phone screens after every step, with codes in view and a run-sheet photo (the long layout is about 10)');
  }
  ok((await page.$$('#hist li')).length >= 1, 'saved in recent list');
  await page.click('#hist li .histopen');
  await page.waitForSelector('#sumDlg[open]');
  ok((await page.textContent('#sumBody')).length > 100, 'tapping a recent scan opens its summary');
  await page.click('#sumClose');
  if (mode !== 'checkin') {
    await page.click('#nextBtn'); await page.waitForTimeout(300);
    ok(!(await page.isVisible('#resultCard')) && (await page.textContent('#modeTitle')) === 'Vehicle Scan', 'next vehicle goes back to the start');
  }
  if (mode === 'auction') {
    // Next truck: opens straight in the last mode used, and Recents keeps one row per truck
    await page.reload(); await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
    await page.click('#demoBtn');
    await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
    ok(!(await page.isVisible('#pickCard')) && /Auction/i.test(await page.textContent('#modeTitle')), 'next read opens in the last mode used (Auction), no pick step');
    await page.waitForTimeout(300);
    const rows = await page.$$eval('#hist li', (l) => l.map((x) => x.textContent));
    ok(rows.length === 1 && /2 scans/.test(rows[0]), 'Recents: one row for the same truck scanned twice: ' + (rows[0] || '').replace(/\s+/g, ' ').slice(0, 80));
    await page.click('#passedBtn'); await page.waitForTimeout(200);
    ok(/Passed/.test(await page.textContent('#outcomeText')) && /Passed/.test(await page.textContent('#hist')), 'Passed is kept with the appraisal and shows in Recents');
    await page.click('#boughtBtn'); await page.fill('#paidAmt', '21000'); await page.click('#paidSave'); await page.waitForTimeout(200);
    ok(/Bought \$21,000/.test(await page.textContent('#hist')) && !(await page.isVisible('#handoffBtn')), 'Bought with what was paid shows in Recents; Check-In hand-off stays switched off');
    ok(await page.isVisible('#laneBar'), 'lane list: today only, sort and compare controls');
    await page.selectOption('#histSort', 'best'); await page.click('#compareBtn');
    ok(await page.$eval('#hist', (e) => e.classList.contains('picking')), 'compare: tap two rows to see them side by side');
    await page.click('#compareBtn');
    ok(/Scanned before/.test(await page.textContent('#codeLines')), 'rescan says what changed since the last scan: ' + ((await page.textContent('#codeLines')).match(/Scanned before[^.]*/) || [''])[0]);
  }
  const sent = await page.evaluate(() => window.__sent);
  ok(sent.length > 20, sent.length + ' scanner commands sent');
  if (mode === 'codes') ok(sent.filter((c) => /^04/.test(c)).length === 1, 'mode 04 only from the confirmed Clear codes tap');
  else ok(!sent.some((c) => c === '04' || /^04/.test(c)), 'never sent mode 04 (clear codes) in ' + mode);
  if (mode === 'auction' || mode === 'trade') ok(!(await page.isVisible('#clearBtn')), 'no Clear codes button in ' + mode);
  if (mode === 'checkin') ok(await page.isVisible('#clearBtn'), 'Clear codes button shown in Check-In');
  ok(monday.length === 0, 'no monday.com calls from the demo truck (' + monday.length + ')');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

// Jonathan's Auction buying rules: a cam code is Walk away in Auction only, and a SuperCab takes $1,500 more off the max bid
async function buyingRules(browser, base, mode) {
  console.log('\nbuying rules: ' + mode + ' (demo truck with P0016, decoded as a SuperCab)');
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  await page.route('https://api.monday.com/**', (r) => r.abort());
  await page.route(/DecodeVinValues/, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ Results: [{
    ModelYear: '2018', Make: 'FORD', Model: 'F-150', Trim: 'XLT', Series: 'F-150', BodyClass: 'Pickup', BodyCabType: 'Extended',
    DisplacementL: '2.7', EngineCylinders: '6', DriveType: '4WD/4-Wheel Drive/4x4', TransmissionSpeeds: '10' }] }) }));
  await page.route(/api\.nhtsa\.gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const wait = setInterval(() => { if (!window.OBD) return; clearInterval(wait); window.OBD.DEMO_TRUCK['03'] = '43 03 03 03 01 71 00 16'; }, 5);
  });
  await page.goto(base + '?mode=' + mode);
  await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
  await page.click('#demoBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForFunction(() => /XLT/.test(document.querySelector('#vehLine').textContent), null, { timeout: 10000 });
  await page.fill('#salePrice', '30000');
  await page.waitForTimeout(200);
  const word = await page.textContent('#callWord'), flags = await page.textContent('#flags'), math = await page.textContent('#bidMath');
  if (mode === 'auction') {
    ok(word === 'Walk away' && /Camshaft code/.test(await page.textContent('#callWhy')), 'cam code P0016 gives Walk away, and says why: ' + word);
    ok(await page.$$eval('#flags li.hard', (l) => l.some((x) => /Camshaft code/.test(x.textContent))), 'camshaft code is a hard red flag');
    ok(/Camshaft code\. We don.t buy these\./.test(flags), 'red flag reads "Camshaft code. We don\'t buy these."');
    ok(/SuperCab\s*\u2212 \$1,500/.test(math), 'SuperCab line in the max bid math: ' + math.replace(/\s+/g, ' '));
    const bid = await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('lccVS.history'))[0]; return r.call && r.call.bid; });
    ok(/Minimum profit\s*\u2212 \$2,500/.test(math), 'still takes the $2,500 minimum profit too' + (bid != null ? ' (max bid ' + bid + ')' : ''));
  } else {
    ok(!/Camshaft code/.test(flags + await page.textContent('#callWhy')), 'Trade: no camshaft buying rule (' + word + ' for its own reasons)');
    ok(!/SuperCab/.test(math), 'Trade: no SuperCab line');
  }
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

async function migration(browser, base) {
  console.log('\nmigration from the old apps');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route(/nhtsa|fonts\.|monday/, (r) => r.abort());
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => {
    localStorage.setItem('lccScan.settings', JSON.stringify({ name: 'Dylan', token: 'tok', fill: true }));
    localStorage.setItem('lccScan.history', JSON.stringify([{ id: 'a1', at: new Date().toISOString(), vin: '1FTEW1EP0KFA00001', stock: 'A00001', assessment: { overall: 'good', findings: [] }, scan: {} }]));
    localStorage.setItem('lccAcq.settings', JSON.stringify({ name: 'Jonathan', minProfit: 3000, fees: 150 }));
    localStorage.setItem('lccAcq.history', JSON.stringify([{ id: 'b1', at: new Date().toISOString(), vin: '1FTEW1EP0KFA00002', assessment: { overall: 'watch', findings: [] }, scan: {} }]));
  });
  await page.goto(base);
  ok((await page.textContent('#modeTitle')) === 'Vehicle Scan', 'opens to the start screen');
  ok((await page.$$('#hist li')).length === 2, 'start screen lists the carried-over scans');
  const s = await page.evaluate(() => JSON.parse(localStorage.getItem('lccVS.settings')));
  ok(s.token === 'tok' && s.name === 'Dylan', 'token and name carried over');
  ok(s.per.auction.minProfit === 3000 && s.per.auction.fees === 150, 'auction profit and fees carried over');
  const h = await page.evaluate(() => JSON.parse(localStorage.getItem('lccVS.history')));
  ok(h.length === 2 && h.find((r) => r.id === 'a1').mode === 'checkin' && h.find((r) => r.id === 'b1').mode === 'auction', 'both histories carried over, tagged by mode');
  ok(await page.evaluate(() => localStorage.getItem('lccScan.settings') !== null && localStorage.getItem('lccAcq.history') !== null), 'old keys left alone');
  await ctx.close();
}

async function testCopy(browser, base) {
  console.log('\ntest copy');
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  await page.route(/nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com|api\.monday\.com/, (r) => r.abort());
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => {
    localStorage.setItem('lccVS.settings', JSON.stringify({ name: 'Dylan', token: 'tok', fill: true, per: {} }));
    localStorage.setItem('lccVS.history', JSON.stringify([{ id: 'live1', mode: 'checkin', at: new Date().toISOString(), assessment: { overall: 'good', findings: [] }, scan: {} }]));
    localStorage.setItem('lccVS.mode', JSON.stringify('checkin'));
  });
  await page.goto(base + 'lcc-vehicle-scan-test/?mode=auction');
  ok(await page.isVisible('.testbar'), 'TEST banner shows');
  const st = await page.evaluate(() => JSON.parse(localStorage.getItem('lccVST.settings')));
  ok(st && st.token === 'tok', 'test copy borrows the live token');
  const lv = await page.evaluate(() => ({ h: JSON.parse(localStorage.getItem('lccVS.history')), m: JSON.parse(localStorage.getItem('lccVS.mode')), th: localStorage.getItem('lccVST.history') }));
  ok(lv.h.length === 1 && lv.h[0].id === 'live1' && lv.m === 'checkin', 'live app data untouched (history and mode)');
  ok(!lv.th || !JSON.parse(lv.th).some((r) => r.id === 'live1'), 'test copy keeps its own history');
  await page.goto(base);
  ok(!(await page.isVisible('.testbar')), 'no TEST banner on the live address');
  await ctx.close();
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  failed += require('./deep-checks-test.js')();
  failed += require('./cel-codes-test.js')();
  failed += require('./vin-basics-test.js')();
  const browser = await chromium.launch();
  try {
    await migration(browser, base);
    await testCopy(browser, base);
    for (const m of (process.env.MODES || 'codes checkin auction trade').split(' ')) await runMode(browser, base, m);
    await buyingRules(browser, base, 'auction');
    await buyingRules(browser, base, 'trade');
  } catch (e) { console.log('  FAIL ' + e.message); failed++; }
  await browser.close(); server.close();
  console.log(failed ? '\n' + failed + ' check(s) failed' : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})();
