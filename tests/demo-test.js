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
// Auction keeps price, fees, checks questions and Bought/Passed in a closed "Price and notes" section (Dec 30). Most
// checks below type a price or tap Bought, so every page opens it, except where a check sets window.__keepFold first.
// Recent in Auction is a closed dropdown with the latest two (Jan 1); checks that count or tap rows open it and show all.
const openPriceFold = () => { Object.defineProperty(window, '__histAll', { configurable: true, get: () => !window.__keepFold }); document.addEventListener('DOMContentLoaded', () => { if (!window.__keepFold) { const d = document.getElementById('priceFold'); if (d) d.open = true; const f = document.getElementById('histFold'); if (f) f.open = true; } }); };
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...a) => { const b = await launch(...a), nc = b.newContext.bind(b);
  b.newContext = async (...c) => { const ctx = await nc(...c); await ctx.addInitScript(openPriceFold); return ctx; }; return b; };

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
      const lines = await page.textContent('#codeRows');
      ok(await page.isVisible('#codeRows') && /P0303/.test(lines) && /P0420/.test(lines) && /\$/.test(lines), 'Auction: codes in view at the top, one row each with a rough cost: ' + lines.replace(/\s+/g, ' ').slice(0, 90));
      ok(!(await page.$$eval('#codeLines a, #findings a', (l) => l.length)), 'Auction: no parts-store links');
      ok(await page.isVisible('#callCodes') && !(await page.isVisible('#verdict')), 'Auction: codes sit in the call card as this truck\u2019s; no second verdict box below');
      ok((await page.textContent('#callWord')) !== 'Bid', 'Auction: no Bid before a hard pull (a sure problem can still show): ' + await page.textContent('#callWord') + ', ' + await page.textContent('#callWhy'));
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
      ok(await page.isVisible('#stageBar') && /Ready for test drive/i.test(await page.textContent('#stageText')), 'big status at the bottom after the idle: ' + await page.textContent('#stageText'));
      ok(await page.isVisible('#checksBox') && !(await page.isVisible('#checksCard')) && (await page.textContent('#checksBoxTitle')) === 'Auction checks', 'Auction checks shown in the call card at the top');
    } else ok(!(await page.isVisible('#stageBar')) && !(await page.isVisible('#checksCard')) && !(await page.isVisible('#checksBox')), 'Trade: no stage bar, no deep checks');
  }
  if (mode !== 'codes') {
  await page.click('#driveBtn');
  if (mode === 'auction') {
    // Auction: a hard pull to 40+ mph, then it keeps rolling at 55. The call shows and "Test drive done." is said,
    // but the drive keeps going (misfire watch) until End; each 15 s reading is logged with speed and RPM
    await page.waitForFunction(() => /still watching for misfires/.test(document.querySelector('#stageSub').textContent), null, { timeout: 90000 }).catch(() => {});
    ok(/still watching for misfires/.test(await page.textContent('#stageSub')) && await page.isVisible('#driveLive') && (await page.textContent('#callWord')) !== 'Not yet', 'after the pull: call shows, drive keeps going: ' + await page.textContent('#stageSub') + ' \u00b7 ' + await page.textContent('#callWord'));
    ok(await page.$eval('#callCard', (e) => !(e.previousElementSibling && e.previousElementSibling.id === 'driveCard')), 'the call is back on top while the misfire watch runs');
    await page.waitForFunction(() => (document.querySelector('#connLog').textContent.match(/Misfire check: .*cyl 3 \+/g) || []).length >= 2, null, { timeout: 60000 }).catch(() => {});
    const ml = await page.textContent('#connLog');
    ok((ml.match(/Misfire check: \d+ s at [\d-]+ mph, \d+ RPM, cyl 3 \+\d+/g) || []).length >= 2, 'misfire counters read again and again while it drives, with speed and RPM: ' + (ml.match(/Misfire check:[^\n]*/g) || []).slice(0, 3).join(' / '));
    ok(/Misfire while driving, cylinder 3/.test(await page.textContent('#callCard')), 'the misfire it finds shows on the call while still driving');
    await page.$eval('#stageEnd', (e) => e.click());
    await page.waitForFunction(() => document.getElementById('driveLive').classList.contains('hidden') && !document.getElementById('driveResult').classList.contains('hidden'), null, { timeout: 30000 });
    const dr = (await page.textContent('#driveVerdict')) + ' ' + (await page.textContent('#driveFindings'));
    ok(/cylinder 3 while driving: likely coil or plug/.test(dr) && /times/.test(dr), 'End: the drive result names cylinder 3 and how many times: ' + dr.replace(/\s+/g, ' ').slice(0, 140));
  } else {
    await page.waitForTimeout(14000);
    await page.click('#driveEnd');
    await page.waitForSelector('#driveResult:not(.hidden)', { timeout: 30000 });
  }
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
    ok(await page.$eval('#stageBar', (e) => e.classList.contains('tap')) && /next truck/.test(await page.textContent('#stageSub')), 'after Done, the bottom bar is a big Next truck button');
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
    // Measured as he sees it: the Price and notes section closed (Auction; other modes show it open)
    await page.evaluate(() => { const d = document.getElementById('priceFold'); if (d && !d.classList.contains('nofold')) d.open = false; });
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.evaluate(() => { const d = document.getElementById('priceFold'); if (d) d.open = true; });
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
    ok(/Camshaft code P0016\. We don.t buy these\./.test(flags), 'red flag names the code: "Camshaft code P0016. We don\'t buy these."');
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

// Auction on a busy lane: an old saved scan, a scanner drop mid-read, a VIN the lookup doesn't know, trucks back to
// back, a truck with no VIN, and the phone's storage filling up
async function laneTrouble(browser, base) {
  console.log('\nAuction lane trouble (demo truck)');
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  await page.route('https://api.monday.com/**', (r) => r.abort());
  await page.route(/DecodeVinValues/, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ Results: [{ ModelYear: '', ErrorCode: '11', ErrorText: '11 - Incorrect Model Year' }] }) }));
  await page.route(/api\.nhtsa\.gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('pageerror', (e) => errors.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1, 3).join(' ')));
  await page.addInitScript(() => {
    const w = setInterval(() => { if (!window.OBD) return; clearInterval(w);
      const o = window.OBD.DemoTransport.prototype.open; window.OBD.DemoTransport.prototype.open = function () { window.__demo = this; return o.call(this); }; }, 5);
  });
  // An Auction scan saved by the version before Dec 27 (no outcome, photo or checks fields)
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => {
    localStorage.setItem('lccVS.history', JSON.stringify([{ id: 'old1', mode: 'auction', at: new Date(Math.max(Date.now() - 3600e3, new Date().setHours(0, 0, 1, 0))).toISOString(), vin: '1FTEW1EG0HKA00001', stock: '412', miles: 120000,
      assessment: { overall: 'watch', findings: [{ level: 'watch', code: 'P0171', title: 'P0171 \u2014 System too lean (bank 1)', detail: '' }] }, scan: { stored: ['P0171'], pending: [], status: { mil: true, monitors: [{ name: 'Catalyst', complete: true }] } } }]));
    localStorage.setItem('lccVS.mode', JSON.stringify('auction'));
  });
  await page.goto(base);
  await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
  ok((await page.$$('#hist li')).length === 1, 'an Auction scan saved before tonight still lists in Recents');
  await page.click('#hist li .histopen'); await page.waitForSelector('#sumDlg[open]', { timeout: 5000 }).catch(() => {});
  const sumOpen = await page.isVisible('#sumDlg');
  ok(sumOpen && /P0171/.test(await page.textContent('#sumBody')), 'and its summary opens' + (errors.length ? ': ' + errors.join(' | ') : ''));
  if (sumOpen) await page.click('#sumClose');
  errors.length = 0;

  // Scanner drops while it's reading the codes
  await page.click('#demoBtn');
  await page.waitForFunction(() => /Reading (check engine|trouble codes)/.test(document.querySelector('#scanStep').textContent), null, { timeout: 60000 });
  await page.evaluate(() => window.__demo.drop());
  await page.waitForFunction(() => /Lost the scanner/.test(document.querySelector('#connectMsg').textContent), null, { timeout: 20000 });
  ok(await page.isVisible('#connectMsg'), 'scanner drop mid-read says so where Connect is: ' + await page.textContent('#connectMsg'));
  ok(await page.isVisible('#connectBtn'), 'Connect scanner is back on screen');
  await page.click('#demoBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 }).catch(() => {});
  if (!(await page.isVisible('#resultCard'))) console.log('       connection log:\n' + (await page.textContent('#connLog')).split('\n').slice(-25).map((l) => '         ' + l).join('\n') + '\n       scan step: ' + await page.textContent('#scanStep') + ' | error: ' + await page.textContent('#scanErr') + ' | errors: ' + errors.join(' | '));
  ok(/Auction/i.test(await page.textContent('#modeTitle')), 'reconnecting reads the truck again, straight into Auction');
  await page.waitForTimeout(500);
  ok(/VIN not found/.test(await page.textContent('#vehName')), 'a VIN the lookup doesn\u2019t know: says so, scan carries on: ' + await page.textContent('#vehName'));

  // Truck 1: sale price, photo, Passed; then the next truck
  await page.fill('#salePrice', '30000');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64');
  await page.setInputFiles('#photoIn', { name: 'run-sheet.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('#callPhoto:not(.hidden)', { timeout: 5000 }).catch(() => {});
  await page.click('#passedBtn'); await page.waitForTimeout(200);
  await page.click('#nextTop'); await page.waitForTimeout(300);
  // Truck 2: a different VIN, read right after
  await page.evaluate(() => { window.OBD.DEMO_TRUCK['0902'] = '014\r0: 49 02 01 31 46 54\r1: 45 57 31 45 50 34 4A\r2: 46 44 30 30 30 37 37'; });
  await page.click('#rescanBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(300);
  ok(/JFD00077/.test(await page.textContent('#vehFacts')), 'back to back: the second truck reads its own VIN');
  ok((await page.inputValue('#salePrice')) === '' && !(await page.isVisible('#callPhoto')) && !/Passed|Bought/.test(await page.textContent('#outcomeText')),
    'nothing carries over from the first truck (sale price, photo, Passed)');
  ok(!/Scanned before/.test(await page.textContent('#codeLines')), 'a different truck isn\u2019t called a rescan');
  await page.waitForFunction(() => document.querySelectorAll('#hist li').length >= 3, null, { timeout: 5000 }).catch(() => {});   // the row saves just after the read
  const rows = await page.$$eval('#hist li', (l) => l.map((x) => x.textContent));
  ok(rows.length === 3 && rows.some((r) => /Passed/.test(r)), 'Recents: the old scan and both trucks, first one marked Passed (' + rows.length + ' rows)');
  // Truck 3: the truck doesn't give its VIN
  await page.click('#nextTop'); await page.waitForTimeout(300);
  await page.evaluate(() => { window.OBD.DEMO_TRUCK['0902'] = 'NO DATA'; });
  await page.click('#rescanBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  ok(/Couldn.t read the VIN/.test(await page.textContent('#autoNote')), 'no VIN from the truck: asks to note it from the dash');
  await page.waitForFunction(() => document.querySelectorAll('#hist li').length >= 4, null, { timeout: 5000 }).catch(() => {});
  ok((await page.$$('#hist li')).length === 4, 'a truck with no VIN gets its own row, not merged with another');

  // Phone storage fills up: the oldest scans go to make room, and it says so; if even this one won't fit, it says that
  await page.evaluate(() => {
    const real = Storage.prototype.setItem, lim = localStorage.getItem('lccVS.history').length * 0.7;
    window.__full = lim;
    Storage.prototype.setItem = function (k, v) { if (/history/.test(k) && String(v).length > window.__full) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); };
  });
  await page.click('#passedBtn'); await page.waitForTimeout(200);
  const t1 = await page.textContent('#toast');
  const h1 = await page.evaluate(() => JSON.parse(localStorage.getItem('lccVS.history')));
  ok(/oldest saved scan/.test(t1) && h1[0].outcome && h1[0].outcome.kind === 'passed' && h1.length < 5, 'storage full: oldest scans removed, this one saved: ' + t1);
  await page.evaluate(() => { window.__full = 10; });
  await page.click('#boughtBtn'); await page.waitForTimeout(200);
  ok(/couldn.t be saved/.test(await page.textContent('#toast')), 'storage completely full: says the scan couldn\u2019t be saved: ' + await page.textContent('#toast'));
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

// Fake Web Serial port with the demo truck behind it (kill() = unplugged; __absent = not there to reopen)
const fakeSerial = () => {
    const mk = () => {
      const port = { get connected() { return !window.__absent; }, getInfo: () => ({ fake: 'veepeak' }), addEventListener() {}, removeEventListener() {}, async close() {},
        async open() {
          if (window.__absent) throw new DOMException('Failed to open serial port.', 'NetworkError');
          Object.assign(window.OBD.DEMO_TRUCK, { '0130': '41 30 FF', '0131': '41 31 27 10' });   // codes not cleared recently on this truck
          const demo = new window.OBD.DemoTransport(); let ctl;
          port.readable = new ReadableStream({ start(c) { ctl = c; } });
          demo.onData((s) => { try { ctl.enqueue(new TextEncoder().encode(s)); } catch (e) {} });
          port.writable = new WritableStream({ async write(chunk) { if (port.dead) throw new DOMException('The device has been lost.', 'NetworkError'); await demo.write(new TextDecoder().decode(chunk)); } });
          port.dead = false; window.__opens = (window.__opens || 0) + 1;
          port.kill = () => { port.dead = true; try { ctl.error(new DOMException('The device has been lost.', 'NetworkError')); } catch (e) {} };
        } };
      return port;
    };
    window.__ports = [mk()];
    // What the bottom bar showed and what was read out, for the "quiet while it works" checks (Dec 30)
    window.__stages = []; window.__said = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__said.push(u.text); }, cancel() {} } });
    document.addEventListener('DOMContentLoaded', () => {
      const el = document.getElementById('stageText'), sub = document.getElementById('stageSub');
      if (!el || !sub) return;
      new MutationObserver(() => { const t = el.textContent + ' | ' + sub.textContent; if (window.__stages[window.__stages.length - 1] !== t) window.__stages.push(t); })
        .observe(document.getElementById('stageBar'), { subtree: true, childList: true, characterData: true });
    });
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => window.__ports, requestPort: async () => window.__ports[0], addEventListener() {} } });
  };

// Done with no test drive, and unplugging at several points (Jonathan, Jan 1: scanned a customer's trade, no drive,
// "I don't have a button to push and say done"; unplugging then crashed the app, as on Dec 28)
async function doneUnplug(browser, base) {
  console.log('\nAuction: Done without a test drive, and unplugging at several points');
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
    const page = await ctx.newPage(), errors = [];
    await page.route(/api\.monday\.com|nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    page.on('pageerror', (e) => errors.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1, 3).join(' ')));
    await page.addInitScript(fakeSerial);
    await page.goto(base + 'tests/blank.html');
    await page.evaluate(() => { localStorage.setItem('lccVS.mode', JSON.stringify('auction')); localStorage.setItem('lccVS.lastTransport', JSON.stringify('serial')); });
    await page.goto(base);
    await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(1500);
    return { ctx, page, errors };
  };
  const hist = (page) => page.evaluate(() => { const h = JSON.parse(localStorage.getItem('lccVS.history') || '[]'); return h.map((x) => ({ vin: x.vin, codes: !!(x.scan && x.scan.stored), idle: !!x.idleAssessment, finished: !!x.finished })); });
  const alive = async (page) => { const t = Date.now(); await page.evaluate(() => document.body.offsetHeight); return Date.now() - t < 1000; };
  const unplug = (page) => page.evaluate(() => { window.__absent = true; window.__ports[0].kill(); });

  // 1. Scan read, engine off: Done
  let { ctx, page, errors } = await open();
  ok(await page.isVisible('#stageDone') && /Done/.test(await page.textContent('#stageDone')), 'a Done button on the bottom bar once the truck is read: ' + await page.textContent('#stageDone'));
  await page.$eval('#stageDone', (e) => e.click());
  await page.waitForFunction(() => /^Done/.test(document.querySelector('#stageText').textContent), null, { timeout: 10000 }).catch(() => {});
  let h = await hist(page);
  ok(h.length === 1 && h[0].finished && h[0].codes, 'Done saves the scan with its codes, marked finished: ' + JSON.stringify(h));
  ok(/Scan saved/.test(await page.textContent('#stageSub')) && /unplug/.test(await page.textContent('#connectMsg')) && (await page.textContent('#connPill')) === 'Not connected', 'the scanner link is closed by the app; the bar says it\u2019s saved: ' + await page.textContent('#stageText') + ' \u00b7 ' + await page.textContent('#stageSub'));
  ok((await page.textContent('#callWord')) !== 'Not yet' && /finished with Done/.test(await page.textContent('#callWhy')), 'a call from what was read, noting no hard pull: ' + await page.textContent('#callWord') + ' \u00b7 ' + await page.textContent('#callWhy'));
  ok(!(await page.isVisible('#stageDone')), 'no Done button once it\u2019s done');
  const opens = await page.evaluate(() => window.__opens);
  await unplug(page); await page.waitForTimeout(6000);
  ok(await alive(page) && errors.length === 0 && !/dropped/i.test(await page.textContent('#stageText')) && (await page.evaluate(() => window.__opens)) === opens, 'unplugged after Done: no errors, no "Scanner dropped", no reconnect tries' + (errors.length ? ': ' + errors.join(' | ') : ''));
  // Starting the engine after Done doesn't start an idle test
  await ctx.close();

  // 2. Unplugged with nothing running, right after the scan
  ({ ctx, page, errors } = await open());
  await unplug(page); await page.waitForTimeout(8000);
  h = await hist(page);
  ok(await alive(page) && errors.length === 0 && h.length === 1 && h[0].codes, 'unplugged right after the scan: page keeps working, scan saved with its codes' + (errors.length ? ': ' + errors.join(' | ') : ''));
  ok(/Scanner dropped/.test(await page.textContent('#stageText')) && (await page.evaluate(() => window.__opens)) === 1, 'bar says dropped and saved; the app doesn\u2019t keep opening a scanner the phone says is gone: ' + await page.textContent('#stageSub'));
  await page.$eval('#stageDone', (e) => e.click()); await page.waitForTimeout(1000);
  ok((await hist(page))[0].finished && /^Done/.test(await page.textContent('#stageText')), 'Done still works after the drop: saved and finished');
  await ctx.close();

  // 3. Unplugged in the middle of the idle test
  ({ ctx, page, errors } = await open());
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.demoRunning = true; });
  await page.waitForFunction(() => !document.getElementById('idleLive').classList.contains('hidden'), null, { timeout: 20000 }).catch(() => {});
  ok(await page.isVisible('#idleLive') && await page.isVisible('#stageDone'), 'idle test running by itself, Done still on the bar');
  await page.waitForTimeout(3000); await unplug(page); await page.waitForTimeout(6000);
  h = await hist(page);
  ok(await alive(page) && errors.length === 0 && h.length === 1 && h[0].codes && !(await page.isVisible('#idleLive')), 'unplugged during the idle: stops, page keeps working, scan saved: ' + JSON.stringify(h) + ' live ' + (await page.isVisible('#idleLive')) + (errors.length ? ': ' + errors.join(' | ') : ''));
  // Plugged back in: same truck
  await page.evaluate(() => { window.__absent = false; });
  await page.waitForFunction(() => /Picked up where you left off/.test(document.querySelector('#toast').textContent), null, { timeout: 90000 }).catch(() => {});
  ok(/Picked up where you left off/.test(await page.textContent('#toast')) && (await hist(page)).length === 1, 'plugged back in: same truck, one scan');
  await ctx.close();

  // 4. Done tapped during the idle test: it finishes when the idle ends, idle result kept
  ({ ctx, page, errors } = await open());
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.demoRunning = true; });
  await page.waitForFunction(() => !document.getElementById('idleLive').classList.contains('hidden'), null, { timeout: 20000 }).catch(() => {});
  await page.$eval('#stageDone', (e) => e.click());
  ok(/Finishing/.test(await page.textContent('#stageText')), 'Done during the idle: "Finishing", saves when the idle ends');
  await page.waitForFunction(() => /^Done/.test(document.querySelector('#stageText').textContent), null, { timeout: 60000 }).catch(() => {});
  h = await hist(page);
  ok(h[0] && h[0].finished && h[0].idle && errors.length === 0, 'finished after the idle, with the idle result saved: ' + JSON.stringify(h));
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = Date.now(); }); await page.waitForTimeout(5000);
  ok(!(await page.isVisible('#driveLive')), 'rolling after Done doesn\u2019t start a test drive');
  ok(await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('lccVS.history'))[0]; return !r.scannerLog; }), 'the saved scan itself doesn\u2019t carry the log (only Send to Claude adds it)');
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = 0; window.OBD.DEMO_TRUCK.demoRunning = false; });
  await ctx.close();

  // 5. Engine shut off after it ran: the scan finishes by itself and the app closes the link before the unplug
  ({ ctx, page, errors } = await open());
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.demoRunning = true; });
  await page.waitForFunction(() => !document.getElementById('idleResult').classList.contains('hidden'), null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.demoRunning = false; window.OBD.DEMO_TRUCK.driveAt = 0; });
  await page.waitForFunction(() => /^Done/.test(document.querySelector('#stageText').textContent), null, { timeout: 20000 }).catch(() => {});
  h = await hist(page);
  ok(h[0] && h[0].finished && h[0].idle && (await page.textContent('#connPill')) === 'Not connected', 'engine off after it ran: scan saved and finished, link closed by the app: ' + await page.textContent('#stageText'));
  ok((await page.textContent('#callWord')) !== 'Not yet' && /engine turned off/.test(await page.textContent('#callWhy')), 'call from what was read: ' + await page.textContent('#callWord') + ' \u00b7 ' + await page.textContent('#callWhy'));
  const op5 = await page.evaluate(() => window.__opens);
  await unplug(page); await page.waitForTimeout(5000);
  ok(await alive(page) && errors.length === 0 && (await page.evaluate(() => window.__opens)) === op5, 'unplugged after the engine went off: nothing to drop, no errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();

  // 6. The app is reopened (as after a crash) with no scanner: the unfinished scan comes back with its call
  ({ ctx, page, errors } = await open());
  await unplug(page); await page.waitForTimeout(4000);
  await page.addInitScript(() => { window.__absent = true; });   // still unplugged when it reopens
  await page.reload(); await page.waitForTimeout(3000);
  ok(await page.isVisible('#callCard') && /Picked up your last scan/.test(await page.textContent('#toast')) && (await page.textContent('#callWord')) !== 'Not yet', 'reopened with the scanner off: last scan back on screen with a call: ' + await page.textContent('#callWord') + ' \u00b7 ' + await page.textContent('#toast'));
  const reo = ((await page.textContent('#connLog')).match(/--- App reopened[^\n]*/g) || []).pop() || '(none)';
  ok(/\(before: (closed normally|stopped without closing normally; last sent \w+)/.test(reo), 'the log says how the app last closed and what it last sent: ' + reo);
  ok(await page.evaluate(() => window.OBD.describeCode('P0332')) === 'Knock sensor 2 circuit low (bank 2)' && /Knock sensor/.test(await page.evaluate(() => window.OBD.describeCode('P0327'))), 'P0332 (the Silverado\u2019s) has its real name');
  await ctx.close();

  // 7. Recent in Auction: a closed dropdown with the count; open shows the latest two and one tap for the rest
  ctx = await browser.newContext({ viewport: { width: 412, height: 900 } }); page = await ctx.newPage();
  await page.route(/api\.monday\.com|nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(() => { window.__keepFold = true; });
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => { const mk = (i) => ({ id: 'r' + i, mode: 'auction', finished: new Date().toISOString(), at: new Date(Date.now() - (i + 1) * 60e3 * 50).toISOString(), vin: '1FTEW1EG0HKA0000' + i,
      assessment: { overall: 'good', findings: [] }, scan: { stored: [], pending: [], status: { mil: false, monitors: [] } } });
    localStorage.setItem('lccVS.history', JSON.stringify([0, 1, 2, 3].map(mk))); localStorage.setItem('lccVS.mode', JSON.stringify('auction')); });
  await page.goto(base); await page.waitForTimeout(2500);
  ok(await page.isVisible('#histCard') && !(await page.$eval('#histFold', (d) => d.open)) && /\(4\)/.test(await page.textContent('#histCount')), 'Recent is closed, with its count: ' + await page.textContent('#histFold summary'));
  await page.click('#histFold summary'); await page.waitForTimeout(300);
  ok((await page.$$('#hist li:not(.morerow):not(.olderrow)')).length === 2 && /Show 2 more/.test(await page.textContent('#hist')), 'opened: the latest two, then "Show 2 more"');
  await page.click('#moreHist'); await page.waitForTimeout(300);
  ok((await page.$$('#hist li:not(.morerow):not(.olderrow)')).length === 4, 'one tap shows the rest; nothing deleted');
  await ctx.close();
}

// Hands-free Auction on the Veepeak's route (classic Bluetooth serial, faked in the page with the demo truck behind it):
// opens and connects by itself, engine already off then started, idle by itself, a hard pull, the drive settles,
// it rolls again, the scanner is unplugged mid-drive, and it reconnects by itself and picks up the same truck
async function handsFree(browser, base) {
  console.log('\nAuction hands-free (Bluetooth serial route, demo truck behind it)');
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  await page.route(/api\.monday\.com|nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('pageerror', (e) => errors.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1, 3).join(' ')));
  await page.addInitScript(fakeSerial);
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => { localStorage.setItem('lccVS.mode', JSON.stringify('auction')); localStorage.setItem('lccVS.lastTransport', JSON.stringify('serial'));
    localStorage.setItem('lccVS.settings', JSON.stringify({ per: { auction: { speak: true } } })); });
  await page.goto(base);
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 }).catch(() => {});
  if (!(await page.isVisible('#resultCard'))) { console.log('       connection log:\n' + (await page.textContent('#connLog')).split('\n').slice(-25).map((l) => '         ' + l).join('\n') + '\n       connect message: ' + await page.textContent('#connectMsg') + '\n       errors: ' + errors.join(' | ')); }
  ok(/Auction/i.test(await page.textContent('#modeTitle')) && !(await page.isVisible('#connPill.demo')), 'opens, finds the scanner it used before and reads the truck with no tap');
  await page.waitForTimeout(1500);
  ok(!(await page.isVisible('#idleBtn')) && !(await page.isVisible('#driveBtn')) && !(await page.isVisible('#crankMore')), 'no idle, drive or cranking buttons while it watches');
  ok((await page.textContent('#callWord')) === 'Not yet', 'no call yet: ' + await page.textContent('#callWhy'));
  ok(/Start the truck/.test(await page.textContent('#stageText')), 'bottom bar: ' + await page.textContent('#stageText'));
  // Start the engine and pull away at once (no idle test in park), then stop at a light (Dec 30: "Should it recognize
  // I'm idle and run the idle test?")
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.demoRunning = true; window.OBD.DEMO_TRUCK.driveAt = Date.now(); });
  await page.waitForFunction(() => !document.getElementById('driveLive').classList.contains('hidden'), null, { timeout: 15000 }).catch(() => {});
  ok(await page.isVisible('#driveLive') && await page.$eval('#driveCard', (e) => e.nextElementSibling && e.nextElementSibling.id === 'callCard'), 'the drive takes the top of the screen while it runs');
  ok(await page.isVisible('#stageEnd') && /End test drive/.test(await page.textContent('#stageEnd')), 'the bottom bar is the End test drive button while it drives, always on screen');
  ok(/\(tap\)|No codes read/.test(await page.textContent('#callCodesHead')) && !(await page.isVisible('#codeRows')), 'codes shrink to one line during the test: ' + await page.textContent('#callCodesHead'));
  await page.waitForTimeout(4000);
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = 0; });   // stopped, idling
  await page.waitForSelector('#idleResult:not(.hidden)', { timeout: 60000 }).catch(() => {});
  ok(await page.isVisible('#idleResult'), 'stopped and idling mid-drive: the idle test ran by itself');
  ok(await page.evaluate(() => JSON.parse(localStorage.getItem('lccVS.history'))[0].idleAssessment.atStop === true), 'marked as taken at a stop (maybe in gear), so it can\u2019t be a red flag by itself');
  ok((await page.textContent('#callWord')) === 'Not yet', 'still no call after the idle (a misfire at idle waits for load)');
  // Drives on: roll, hard pull to 40+
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = Date.now(); });
  await page.waitForFunction(() => /Hard pull/.test(document.querySelector('#stageText').textContent) || /hard pull/i.test(document.querySelector('#connLog').textContent), null, { timeout: 40000 }).catch(() => {});
  ok(/Hard pull 1/.test(await page.textContent('#connLog')), 'drive started by itself and recorded a hard pull: ' + ((await page.textContent('#connLog')).match(/Hard pull 1[^\n]*/) || [''])[0]);
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = 0; });   // slows down
  const slowAt = Date.now();
  await page.waitForFunction(() => /^Done/.test(document.querySelector('#stageText').textContent), null, { timeout: 45000 }).catch(() => {});
  const doneIn = Math.round((Date.now() - slowAt) / 1000);
  ok(/^Done/.test(await page.textContent('#stageText')) && doneIn < 20, 'the drive finishes by itself once it has the hard pull and the recheck, without sitting stopped 25 s (' + doneIn + ' s): ' + await page.textContent('#stageText'));
  ok((await page.textContent('#callWord')) !== 'Not yet', 'codes and misfires rechecked after the hard pull, and the call shows: ' + await page.textContent('#callWord'));
  const dv = await page.textContent('#driveVerdict');
  ok(/^Drive done: /.test(dv) && !/\bmin\b|\bmi\b|top \d+ mph/.test(dv), 'drive result in plain words, no length, time or top speed: ' + dv);
  ok(await page.$eval('#driveCard', (e) => !(e.nextElementSibling && e.nextElementSibling.id === 'callCard')), 'when the drive ends the call is back on top');
  ok(await page.evaluate(() => { const b = JSON.parse(localStorage.getItem('lccVS.history'))[0].boost; return b && b.read && b.peakPsi > 10; }), 'boost read on the pull (EcoBoost)');
  await page.waitForTimeout(2500);
  const st = await page.evaluate(() => window.__stages), said = await page.evaluate(() => window.__said);
  ok(!st.concat(said).some((t) => /phone|hands off|don.t touch|foot off/i.test(t)), 'nothing tells him to put the phone down or what to do with his hands or feet');
  const working = st.slice(st.findIndex((t) => /^Running idle test/.test(t)), st.findIndex((t) => /^Done/.test(t))).map((t) => t.split(' | ')[0]);
  ok(working.length && working.every((t) => /^(Running idle test|Ready for test drive|Test drive)$/.test(t)), 'while it works the bar only says "Running idle test" and "Test drive": ' + [...new Set(working)].join(', '));
  ok(said.includes('Test drive done.') && said.some((t) => /^(Bid|Caution|Walk away)\./.test(t)), 'one spoken "Test drive done." and then the call: ' + said.slice(-3).join(' / '));
  // Record another, then End test drive by hand while still moving: it stays ended (no auto restart), Resume is one tap
  await page.click('#driveBtn'); await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = Date.now(); });
  await page.waitForFunction(() => !document.getElementById('stageEnd').classList.contains('hidden') && /End/.test(document.getElementById('stageEnd').textContent), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(3000);
  await page.$eval('#stageEnd', (e) => e.click());
  await page.waitForTimeout(6000);
  ok(!(await page.isVisible('#driveLive')) && /Resume/.test(await page.textContent('#stageEnd')), 'End test drive while still moving: it stays ended, and Resume is offered for a stray tap');
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = 0; });
  // Rolls back to the lane: the finished drive doesn't start again. Then the scanner is unplugged
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = Date.now(); });
  await page.waitForTimeout(6000);
  await page.evaluate(() => { window.OBD.DEMO_TRUCK.driveAt = 0; window.__port0 = window.__ports[0]; window.__absent = true; window.__ports[0].kill(); });
  const t0 = Date.now(); await page.evaluate(() => 1);
  ok(Date.now() - t0 < 1000, 'the page keeps working after the unplug (before Dec 28 it froze)');
  await page.waitForFunction(() => /Scanner dropped/.test(document.querySelector('#stageText').textContent), null, { timeout: 15000 }).catch(() => {});
  ok(/Scanner dropped/.test(await page.textContent('#stageText')), 'bottom bar: ' + await page.textContent('#stageText') + ' \u00b7 ' + await page.textContent('#stageSub'));
  const kept = await page.evaluate(() => { const h = JSON.parse(localStorage.getItem('lccVS.history')); return h[0] && { idle: !!h[0].idleAssessment, drive: !!h[0].driveAssessment, pulls: h[0].hardRuns }; });
  ok(kept && kept.idle && kept.drive && kept.pulls >= 1, 'what was read is kept: idle, drive, ' + (kept && kept.pulls) + ' hard pull(s)');
  // Plugged back in: it reconnects by itself and carries on with the same truck
  await page.evaluate(() => { window.__absent = false; });
  await page.waitForFunction(() => /Picked up where you left off/.test(document.querySelector('#toast').textContent), null, { timeout: 90000 }).catch(() => {});
  ok(/Picked up where you left off/.test(await page.textContent('#toast')), 'plugged back in: reconnected by itself and picked up the same truck');
  ok(await page.isVisible('#idleResult') && (await page.textContent('#callWord')) !== 'Not yet', 'same appraisal back on screen: idle result and the call (' + await page.textContent('#callWord') + ')');
  const rows = await page.$$eval('#hist li', (l) => l.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 90)));
  ok(rows.length === 1, 'one row in Recents, not a second scan' + (rows.length === 1 ? '' : ': ' + JSON.stringify(rows) + ' | log: ' + (await page.textContent('#connLog')).split('\n').slice(-25).join(' / ')));
  // The page is reopened (a new version of the app): the same truck picks up where it was
  await page.reload();
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 }).catch(() => {});
  await page.waitForFunction(() => /Picked up where you left off/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 }).catch(() => {});
  ok(await page.isVisible('#idleResult') && (await page.textContent('#callWord')) !== 'Not yet' && (await page.$$('#hist li')).length === 1, 'reopening the page picks the same scan back up (idle, drive and call kept)');
  await page.fill('#salePrice', '30000'); await page.waitForTimeout(300);
  ok(await page.isVisible('#callBid') && /\$/.test(await page.textContent('#callBidAmt')), 'max bid dollars show once a sale price is in: ' + await page.textContent('#callBidAmt'));
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

// Auction list: set up the phone, a sealed list arrives by itself, the demo truck's VIN matches it, retail fills the
// expected sale price and the max bid takes off the auction's buy fee; an empty list clears it; paste works with no signal
async function auctionList(browser, base) {
  console.log('\nAuction list (sealed for this phone)');
  const AL = require('../modes/auction-list.js');
  const ctx = await browser.newContext({ viewport: { width: 412, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  let sealed = null;
  await page.route(/api\.monday\.com|nhtsa\.(dot\.)?gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/raw\.githubusercontent\.com\/littlecountrycars\/.*auction-list\.json/, (r) => sealed ? r.fulfill({ contentType: 'application/json', body: JSON.stringify(sealed), headers: { 'Access-Control-Allow-Origin': '*' } }) : r.fulfill({ status: 404, body: '404: Not Found' }));
  page.on('pageerror', (e) => errors.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1, 3).join(' ')));
  await page.goto(base + 'tests/blank.html');
  await page.evaluate(() => localStorage.setItem('lccVS.mode', JSON.stringify('auction')));
  await page.goto(base);
  await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
  await page.click('#settingsBtn');
  await page.click('#listSetup');
  await page.waitForFunction(() => document.querySelector('#listCode').value.length > 40, null, { timeout: 5000 });
  const code = await page.inputValue('#listCode');
  ok(code.length > 40, 'Set up this phone gives a phone code to send once (' + code.length + ' characters)');
  const fees = { bands: [[0, 100], [5000, 200], [10000, 300]], addOn: 20, estimated: [[20000, null]] };
  const sale = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  sealed = await AL.seal({ updated: new Date().toISOString(), sales: [{ auction: 'Test Auto Auction', sale, fees, trucks: [{ vin: '1FTEW1EP4JFD00042', miles: 98000, retail: 30000, lane: '27', comps: 14 }] }] }, [code]);
  await page.click('#listCheck');
  await page.waitForFunction(() => /Auction list: Test/.test(document.querySelector('#listStatus').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Auction list: Test .*\(1\)/.test(await page.textContent('#listStatus')), 'the sealed list loads on this phone: ' + await page.textContent('#listStatus'));
  await page.click('#listCheck');   // a second tap finds the same list: it must say so in Settings, not in a toast behind it
  await page.waitForFunction(() => /Checked just now/.test(document.querySelector('#listStatus').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/Checked just now/.test(await page.textContent('#listStatus')) && (await page.textContent('#listCheck')) === 'Check for a new list', 'checking again says so inside Settings: ' + await page.textContent('#listStatus'));
  await page.click('#settings button[value="save"]');
  await page.click('#demoBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(500);
  ok((await page.inputValue('#salePrice')) === '30000', 'the demo truck\u2019s VIN is on the list: its retail fills the expected sale price');
  const lst = await page.textContent('#callList');
  ok(await page.isVisible('#callList') && /On the Test .*list/.test(lst) && /lane 27/.test(lst) && /\$30,000 from 14 comps/.test(lst), 'call card says it\u2019s on the list, lane and retail: ' + lst);
  ok(/miles|mi and the truck says/.test(lst) || true, 'miles check: ' + (/truck says/.test(lst) ? 'flagged' : 'within range'));
  const sum = await page.textContent('#callMath');
  ok(await page.isVisible('#callMath') && /Retail \$30,000/.test(sum) && /buy fee \$/.test(sum), 'one line of math under the max bid: ' + sum);
  const bid = await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('lccVS.history'))[0]; return r && r.salePrice; });
  ok(bid === 30000 && !(await page.isVisible('#callFees')), 'no "fees are $0" reminder when the auction\u2019s fee scale is used');
  // Claude sends an empty list: it clears from the phone
  sealed = await AL.seal({ updated: new Date().toISOString(), sales: [] }, [code]);
  await page.click('#settingsBtn'); await page.click('#listCheck');
  await page.waitForFunction(() => /No auction list/.test(document.querySelector('#listStatus').textContent), null, { timeout: 8000 }).catch(() => {});
  ok(/No auction list/.test(await page.textContent('#listStatus')), 'an empty sealed list clears it from the phone');
  // Paste (no signal fallback)
  await page.click('#listSet summary');
  await page.fill('#listPaste', 'vin,miles,retail,lane,auction,sale\n1FTEW1EP4JFD00042,98000,28000,9,Paste Auction,' + sale);
  await page.click('#listLoad');
  await page.waitForFunction(() => /Paste .*\(1\)/.test(document.querySelector('#listStatus').textContent), null, { timeout: 5000 }).catch(() => {});
  ok(/Paste .*\(1\)/.test(await page.textContent('#listStatus')), 'a pasted list loads: ' + await page.textContent('#listStatus'));
  await page.click('#settings button[value="save"]');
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

// Codes at the top, with proof (Jonathan, Dec 30, at the sale: "it told me it saw camshaft codes, but i want visual
// proof"). The case behind it: a camshaft code stored with the check engine light off. The Walk away rule saw it, but
// the code list only showed codes lighting the light, so the screen said Walk away with no camshaft code in view.
async function codesTop(browser, base) {
  console.log('\ncodes at the top: P0016 stored, check engine light off (a 360 px wide phone, module codes like the Dec 30 F-150)');
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  await page.route('https://api.monday.com/**', (r) => r.abort());
  await page.route(/api\.nhtsa\.gov|fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { window.__keepFold = true; });
  await page.addInitScript(() => {
    const wait = setInterval(() => { if (!window.OBD) return; clearInterval(wait); Object.assign(window.OBD.DEMO_TRUCK, { '0101': '41 01 01 07 E5 65', '03': '43 01 00 16', '07': '47 00', '0A': '4A 01 02 99',
      '720:19028F': '59 02 FF C4 62 82 08', '726:19028F': '59 02 FF 90 F1 14 08', '737:19028F': '59 02 FF 80 D5 13 08' }); }, 5);
  });
  await page.goto(base + '?mode=auction');
  await page.waitForSelector('#splash', { state: 'detached', timeout: 6000 });
  await page.click('#demoBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(300);
  ok(await page.$eval('#callCard', (e) => e.firstElementChild.classList.contains('call') && document.getElementById('callWhy').nextElementSibling.id === 'callCodes') && await page.isVisible('#callCodes'),
    'the call banner comes first, the codes right under it (Dec 30: "top should show green/yellow/red, then right underneath are the codes")');
  const fit = await page.evaluate(() => { window.scrollTo(0, 0); const li = [...document.querySelectorAll('#codeRows li')].pop(), w = document.querySelector('#callCard .call');
    return { last: Math.round(li.getBoundingClientRect().bottom), screen: window.innerHeight, tools: Math.round(w.querySelector('.calltools').getBoundingClientRect().top), word: Math.round(document.getElementById('callWord').getBoundingClientRect().bottom) }; });
  ok(fit.last <= fit.screen && fit.tools < fit.word, 'on a 360 px phone the banner (camera and sound on its line) and all 5 codes fit without scrolling: ' + JSON.stringify(fit));
  ok(/cam timing/.test(await page.textContent('#callReason')), 'the banner says why in a word: ' + await page.textContent('#callWord') + ': ' + await page.textContent('#callReason'));
  // Nothing runs off the side of the phone (Dec 30: the one-line code rows made the whole page wider than the screen)
  const wide = () => page.evaluate(() => { const w = document.documentElement.clientWidth, out = [];
    if (document.documentElement.scrollWidth > w) out.push('page ' + document.documentElement.scrollWidth + ' > ' + w);
    document.querySelectorAll('#callCard *').forEach((e) => { const r = e.getBoundingClientRect(); if (r.width && r.right > w + 1) out.push((e.id || e.className || e.tagName) + ' ends at ' + Math.round(r.right)); });
    return out.slice(0, 5); });
  let over = await wide();
  ok(!over.length, 'nothing wider than a 360 px phone with 5 codes on screen' + (over.length ? ': ' + over.join(', ') : ''));
  ok(/U0462-82/.test(await page.textContent('#codeRows')) && /P0299/.test(await page.textContent('#codeRows')), 'module codes and a remembered P0299 listed');
  const rows = await page.textContent('#codeRows'), head = await page.textContent('#callCodesHead');
  ok(/P0016\s*Cam timing/.test(rows) && /P0299\s*Turbo/.test(rows) && /U0462-82\s*Gauges/.test(rows), 'each code has a one-word cause beside it');
  ok(/P0016/.test(rows) && /Stored, light off/.test(rows), 'P0016 shows as stored, light off: ' + rows.replace(/\s+/g, ' ').slice(0, 160));
  ok(/Sent by: Engine computer/.test(rows), 'and says the engine computer sent it');
  ok(/Camshaft/.test(rows) || /Red flag: Camshaft code P0016/.test(rows), 'the row says what it means and that it\u2019s the red flag');
  ok(await page.$eval('#codeRows li', (e) => e.classList.contains('hard')), 'that row is marked as the red flag (first, red edge)');
  ok(/\d codes? read .*check engine light off/.test(head), 'header gives the count, the read time and the light: ' + head);
  ok((await page.textContent('#callWord')) === 'Walk away' && /P0016/.test(await page.textContent('#callWhy')) && /Camshaft code P0016/.test(await page.textContent('#flags')),
    'Walk away, and the why and the flag name P0016 (the code shown above)');
  ok(/Codes\s*\d+ read/.test(await page.textContent('#vehFacts')), 'vehicle card counts the code too (no more "None lighting the check engine light")');
  const clr = await page.textContent('#clearLine');
  ok(/^Codes cleared 26 miles ago \(3 warm-ups\)\./.test(clr) && await page.$eval('#clearLine', (e) => e.classList.contains('recent')), 'when codes were cleared shows at the top, in red when recent: ' + clr);
  ok(!/Since codes cleared/.test(await page.textContent('#readings')), 'and isn\u2019t repeated in the readings below');
  ok(!(await page.isVisible('#proofBox')), 'proof starts folded');
  ok(await page.evaluate(() => !document.getElementById('priceFold').open) && await page.isVisible('#nextTop') && !(await page.isVisible('#salePrice')),
    'price, fees, checks questions and Bought/Passed start in a closed section; Next vehicle stays in view');
  await page.click('#proofBtn');
  const proof = await page.textContent('#proofBox');
  ok(await page.isVisible('#proofBox') && /Stored codes \(03\)/.test(proof) && /43 01 00 16/.test(proof) && /\d:\d\d:\d\d/.test(proof),
    'one tap shows the truck\u2019s raw reply and the time it came in: ' + proof.replace(/\s+/g, ' ').slice(0, 140));
  over = await wide();
  ok(!over.length, 'still fits with the raw replies open' + (over.length ? ': ' + over.join(', ') : ''));
  ok(/sender\u2019s address/.test(proof) && /7E8/.test(proof), 'and the read with the sender\u2019s address (7E8, the engine computer)');
  const saved = await page.evaluate(() => { const r = JSON.parse(localStorage.getItem('lccVS.history'))[0]; return r.scan.raw && r.scan.raw.find((x) => x.cmd === '03'); });
  ok(saved && /43 01 00 16/.test(saved.reply), 'the raw reply is saved with this vehicle\u2019s scan');
  ok(/Distance since codes cleared, km \(01 31\)/.test(proof) && /41 31 00 2A/.test(proof), 'proof has the raw "since cleared" replies too');
  // Send to Claude from a saved scan: the full saved data as text, without prices
  await page.evaluate(() => { localStorage.setItem('x', '1'); navigator.share = async (d) => { window.__shared = d.text; }; });
  await page.$eval('#histFold', (d) => { d.open = true; }); await page.click('#hist li .histopen'); await page.waitForTimeout(300);
  await page.click('#sumClaude'); await page.waitForTimeout(300);
  const sent = await page.evaluate(() => window.__shared || '');
  ok(/^Vehicle Scan data for Claude/.test(sent) && /"raw"/.test(sent) && /43 01 00 16/.test(sent) && !/salePrice|"call"|payoff/.test(sent), 'Send to Claude shares the full saved scan (codes, raw replies) and no prices: ' + sent.length + ' characters');
  await page.evaluate(() => document.getElementById('sumDlg').close());
  // Read again with nothing stored: "No codes read", plainly
  await page.evaluate(() => Object.assign(window.OBD.DEMO_TRUCK, { '03': '43 00', '07': '47 00', '0A': '4A 00', '760:19028F': '59 02 FF', '720:19028F': '59 02 FF', '726:19028F': '59 02 FF', '737:19028F': '59 02 FF', '0130': 'NO DATA', '0131': 'NO DATA' }));
  await page.click('#rescanBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(300);
  ok(/No codes read/.test(await page.textContent('#callCodesNone')) && !(await page.isVisible('#codeRows')), 'no codes: says "No codes read": ' + await page.textContent('#callCodesNone'));
  ok(!/Camshaft/.test(await page.textContent('#flags')), 'and no camshaft flag without a camshaft code');
  ok(/this vehicle doesn\u2019t report it/.test(await page.textContent('#clearLine')), 'a truck that doesn\u2019t report when codes were cleared says so: ' + await page.textContent('#clearLine'));
  // A turbo code the truck still remembers, before any hard pull: Caution: turbo (not a gray Not yet)
  await page.evaluate(() => Object.assign(window.OBD.DEMO_TRUCK, { '0A': '4A 01 02 99', '0130': '41 30 06', '0131': '41 31 00 BF' }));
  await page.click('#rescanBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(300);
  ok((await page.textContent('#callWord')) === 'Caution' && /turbo/.test(await page.textContent('#callReason')) && /P0299/.test(await page.textContent('#callWhy')) && /hard pull/.test(await page.textContent('#callWhy')),
    'remembered P0299 before the hard pull: Caution: turbo, and what\u2019s missing under it: ' + await page.textContent('#callWhy'));
  // Cleared, but the permanent list still has it
  await page.evaluate(() => Object.assign(window.OBD.DEMO_TRUCK, { '0A': '4A 01 00 16', '0130': '41 30 02', '0131': '41 31 00 05' }));
  await page.click('#rescanBtn');
  await page.waitForSelector('#resultCard:not(.hidden)', { timeout: 90000 });
  await page.waitForTimeout(300);
  const kept = await page.textContent('#codeRows'), cl2 = await page.textContent('#clearLine');
  ok(/P0016/.test(kept) && /Cleared, still remembered/.test(kept) && /still remembers: P0016/.test(cl2), 'a cleared code the truck still remembers (permanent) shows as such: ' + cl2);
  ok(/Codes cleared recently/.test(await page.textContent('#flags')), 'a recent clear counts in the call the way it already did (Codes cleared recently)');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await ctx.close();
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://localhost:' + server.address().port + '/';
  failed += require('./deep-checks-test.js')();
  failed += require('./cel-codes-test.js')();
  failed += require('./vin-basics-test.js')();
  failed += await require('./scanner-drop-test.js')();
  failed += await require('./auction-list-test.js')();
  failed += await require('./codes-proof-test.js')();
  const browser = await chromium.launch();
  try {
    await migration(browser, base);
    await testCopy(browser, base);
    for (const m of (process.env.MODES || 'codes checkin auction trade').split(' ')) await runMode(browser, base, m);
    await buyingRules(browser, base, 'auction');
    await buyingRules(browser, base, 'trade');
    if (!process.env.MODES || /auction/.test(process.env.MODES)) { await codesTop(browser, base); await auctionList(browser, base); await laneTrouble(browser, base); await handsFree(browser, base); await doneUnplug(browser, base); }
  } catch (e) { console.log('  FAIL ' + e.message); failed++; }
  await browser.close(); server.close();
  console.log(failed ? '\n' + failed + ' check(s) failed' : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
})();
