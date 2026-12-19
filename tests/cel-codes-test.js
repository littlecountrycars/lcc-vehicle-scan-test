/* Auction's engineCodesMilOnly, plain node: which engine codes are listed. Run: node tests/cel-codes-test.js
   (demo-test.js runs it too). */
const path = require('path');
const OBD = require(path.join(__dirname, '..', 'obd.js'));
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };
const scan = (mil, stored, pending, permanent) => ({ status: { mil, dtcCount: stored.length, monitors: [] }, stored, pending, permanent, vin: '1FTEW1EP4JFD00042', vinValid: true });
const listed = (a) => a.findings.filter((f) => f.code).map((f) => f.code).sort().join(',');
const note = (a) => (a.findings.find((f) => /background code/.test(f.title)) || {}).detail || '';

console.log('\ncheck engine light codes only (Auction)');
let a = OBD.assess(scan(false, ['P0456'], ['P0171'], []), null, { milOnly: true });
ok(listed(a) === '' && /P0456, P0171/.test(note(a)) && a.findings.some((f) => /No codes turning on the check engine light/.test(f.title)), 'light off: stored and pending codes counted, not listed');
a = OBD.assess(scan(true, ['P0420', 'P1450'], ['P0300'], ['P0420']), null, { milOnly: true });
ok(listed(a) === 'P0420' && /P1450, P0300/.test(note(a)), 'light on: only the code that lit it (P0420) is listed');
a = OBD.assess(scan(true, ['P0303', 'P0171'], ['P0420'], []), null, { milOnly: true });
ok(listed(a) === 'P0171,P0303' && /P0420/.test(note(a)), 'light on, no permanent list: every stored code listed, pending counted');
a = OBD.assess(scan(false, [], [], ['P0420']), null, { milOnly: true });
ok(listed(a) === 'P0420', 'light off but a permanent code: still listed (the light was on and was cleared)');
a = OBD.assess(scan(false, ['P0700'], ['P0741'], []), null, { milOnly: true });
ok(listed(a) === 'P0700,P0741' && !note(a), 'transmission codes always listed');
a = OBD.assess(scan(false, ['P0456'], ['P0171'], []), null, {});
ok(listed(a) === 'P0171,P0456' && !note(a), 'other modes: every code listed as before');

if (require.main === module) { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); }
module.exports = () => failed;
