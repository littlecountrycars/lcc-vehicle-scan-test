/* Scanner drop, plain node (no browser): a dead link makes every send fail at once and tells the app, and the
   drive and idle loops stop and hand back what they recorded instead of spinning (the Dec 28 freeze on the lot).
   Run: node tests/scanner-drop-test.js (demo-test.js runs it too). */
const path = require('path');
const OBD = require(path.resolve(__dirname, '..', 'obd.js'));
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

async function main() {
  console.log('\nscanner drop: the ELM layer');
  // A link whose writes fail (classic Bluetooth link gone)
  const broken = { onData() {}, async write() { throw new Error('The device has been lost.'); } };
  let e = new OBD.Elm(broken), told = 0; e.onDead = () => told++;
  let err = null; try { await e.send('010C', 500); } catch (x) { err = x; }
  ok(err && err.message === 'SCANNER_LOST' && e.dead && told === 1, 'a failed write marks the scanner lost and tells the app once');
  const t0 = Date.now(); try { await e.send('010D', 5000); } catch (x) {}
  ok(Date.now() - t0 < 50, 'after that every send fails at once (no waiting, no spinning)');
  // A link that takes writes but never answers (adapter powered off)
  const silent = { onData() {}, async write() {} };
  e = new OBD.Elm(silent); told = 0; e.onDead = () => told++;
  for (let i = 0; i < 3; i++) { try { await e.send('010C', 30); } catch (x) {} }
  ok(!e.dead, 'three missed replies before the first read: not called lost (some adapters ignore ATZ)');
  e.watchDead = true; e.misses = 0;
  for (let i = 0; i < 4; i++) { try { await e.send('010C', 30); } catch (x) {} }
  ok(e.dead && told === 1, 'after the first read, 4 missed replies in a row = scanner lost');

  console.log('\nscanner drop: drive and idle loops');
  const demo = new OBD.DemoTransport(); const d = new OBD.Elm(demo); d.isCan = true; d.watchDead = true;
  OBD.DEMO_TRUCK.driveAt = Date.now(); OBD.DEMO_TRUCK.demoRunning = true;
  setTimeout(() => demo.drop('serial'), 1500);
  const ctl = new AbortController(); const stop = setTimeout(() => ctl.abort(), 8000);
  const t1 = Date.now(); const r = await OBD.driveLog(d, { signal: ctl.signal }); clearTimeout(stop);
  ok(r.lost && Date.now() - t1 < 4000, 'drive stops by itself soon after the drop (' + (Date.now() - t1) + ' ms), marked lost');
  ok(r.samples.length > 3, 'and keeps what it recorded before the drop (' + r.samples.length + ' readings)');
  const demo2 = new OBD.DemoTransport(); const d2 = new OBD.Elm(demo2); d2.watchDead = true;
  setTimeout(() => demo2.drop('serial'), 800);
  const t2 = Date.now(); const ir = await OBD.idleCheck(d2, { seconds: 10 });
  ok(ir.lost && Date.now() - t2 < 3000, 'idle check stops soon after the drop, marked lost (' + (Date.now() - t2) + ' ms)');
  OBD.DEMO_TRUCK.driveAt = 0; OBD.DEMO_TRUCK.demoRunning = false;
  // A dead scanner never spins the drive loop: it returns at once, it doesn't loop with no pause
  const t3 = Date.now(); const r3 = await OBD.driveLog(e, {}); ok(r3.lost && Date.now() - t3 < 50, 'drive loop on a scanner already lost returns at once');
}
module.exports = async () => { await main(); return failed; };
if (require.main === module) main().then(() => { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); });
