/* Codes at the top (Auction, Dec 30): which computer sent each code, and the raw reply kept as proof.
   Plain node: node tests/codes-proof-test.js (demo-test.js runs it too). */
const path = require('path');
const OBD = require(path.resolve(__dirname, '..', 'obd.js'));
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

async function main() {
  console.log('\ncodes proof: who sent each code');
  let by = OBD.framesByEcu(['7E8 06 43 02 03 03 01 71', '7E9 04 43 01 07 00'], '6');
  ok(JSON.stringify(OBD.parseDtcs([by['7E8']], 0x43)) === '["P0303","P0171"]' && JSON.stringify(OBD.parseDtcs([by['7E9']], 0x43)) === '["P0700"]',
    'single frames: engine computer P0303 P0171, transmission computer P0700');
  by = OBD.framesByEcu(['7E810 0A 43 04 00 16 00 17', '7E8 21 03 01 01 71 00 00'], '6');
  ok(JSON.stringify(OBD.parseDtcs([by['7E8']], 0x43)) === '["P0016","P0017","P0301","P0171"]', 'multi-frame reply put back together (padding dropped)');
  by = OBD.framesByEcu(['18DAF110 04 43 01 00 16', '18DAF118 02 43 00'], '7');
  ok(OBD.parseDtcs([by['18DAF110']], 0x43)[0] === 'P0016' && OBD.parseDtcs([by['18DAF118']], 0x43).length === 0, '29-bit addresses read too');
  ok(!Object.keys(OBD.framesByEcu(['43 02 03 03 01 71', 'NO DATA'], '6')).length, 'a reply without addresses is left unknown, never guessed');

  console.log('\ncodes proof: on the demo truck');
  const script = Object.assign({}, OBD.DEMO_TRUCK, { '0101': '41 01 01 07 E5 65', '03': '43 01 00 16', '07': '47 00', '0A': '4A 00' });
  const demo = new OBD.DemoTransport(script), elm = new OBD.Elm(demo);
  await elm.init(() => {});
  const r = await OBD.runScan(elm, () => {});
  const raw03 = r.raw.find((x) => x.cmd === '03');
  ok(raw03 && /43 01 00 16/.test(raw03.reply) && !isNaN(new Date(raw03.at)), 'the stored-code reply and its time are kept with the scan: ' + (raw03 && raw03.reply));
  ok(r.raw.some((x) => x.cmd === '0101') && r.raw.some((x) => x.cmd === '07') && r.raw.some((x) => x.cmd === '0A'), 'light, pending and permanent replies kept too');
  ok(r.stored.includes('P0016') && r.status && r.status.mil === false, 'P0016 stored with the light off (the case from the Dec 30 sale)');
  const who = await OBD.whoSent(elm);
  ok(JSON.stringify(who.codes['P0016:stored']) === '["Engine computer"]', 'P0016 came from the engine computer');
  ok(who.raw.length === 3 && who.raw.every((x) => x.headers), 'the read with addresses is kept as proof as well');
  ok(demo.heads === false, 'headers are turned back off afterwards');
  const again = await OBD.runScan(elm, () => {});
  ok(JSON.stringify(again.stored) === '["P0016"]', 'normal reads after it still decode the same');
  const aft = await OBD.afterDrive(elm);
  ok(aft.raw.length === 2 && aft.raw[0].cmd === '03', 'the after-drive code check keeps its raw replies');
}

module.exports = async () => { await main(); return failed; };
if (require.main === module) main().then(() => { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); });
