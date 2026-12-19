/* Year and F-150 engine read from the VIN itself, used until the NHTSA lookup answers (poor signal at the
   auction). Plain node: run node tests/vin-basics-test.js (demo-test.js runs it too). */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const vinBasics = new Function(src.slice(src.indexOf('const VIN_YEAR'), src.indexOf('  async function decodeVin')) + '; return vinBasics;')();
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };
console.log('\nVIN basics (no signal needed)');
const cases = [
  ['1FTEW1EG7HKD57918', '2017 Ford F-150 3.5L V6 EcoBoost'],
  ['1FTEW1EP4JFD00042', '2018 Ford F-150 2.7L V6 EcoBoost'],
  ['1FTEW1E88HFA00000', '2017 Ford F-150 3.5L V6'],
  ['1FTFX1EF2FFA00000', '2015 Ford F-150 5.0L V8'],
  ['1FTFW1E58JFA00001', '2018 Ford F-150 5.0L V8'],
  ['1FTEW1CB0KKD00000', '2019 Ford F-150 3.3L V6'],
  ['1FTEW1EF0JFA00000', '2018 Ford F-150'],          // F is the 5.0 only through 2017: engine left blank
  ['5TFDY5F10LX000000', '2020'],                     // not a Ford: year only
];
for (const [vin, label] of cases) { const d = vinBasics(vin); ok(d && d.label === label && d.local, vin + ': ' + (d && d.label)); }
ok(vinBasics('1FTEW1EG7HKD5791') === null, 'short VIN: nothing');
if (require.main === module) { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); }
module.exports = () => failed;
