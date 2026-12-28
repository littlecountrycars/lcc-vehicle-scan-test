/* Auction lists, plain node: sealing for phones, opening, a week's keep, VIN matching, fee scale and the bid that
   fits under it. Fee numbers here are made up (real buy fees stay out of this public repo).
   Run: node tests/auction-list-test.js (demo-test.js runs it too). */
const path = require('path');
const AL = require(path.resolve(__dirname, '..', 'modes/auction-list.js'));
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };
const FEES = { bands: [[0, 100], [5000, 200], [10000, 300]], addOn: 20, estimated: [[10000, null]] };
const LIST = { updated: '2026-12-29T20:00:00Z', sales: [{ auction: 'Test Auto Auction', sale: '2026-12-30', fees: FEES,
  trucks: [{ vin: '1FTEW1EG0HKA00001', miles: 120000, retail: 14000, lane: '12', comps: 13 }, { vin: '1FTFW1EF0DKA00002', miles: 150000, retail: 9000 }] }] };

async function main() {
  console.log('\nauction lists: sealing');
  const a = await AL.makePhoneKey(), b = await AL.makePhoneKey(), c = await AL.makePhoneKey();
  const sealed = await AL.seal(LIST, [a.code, b.code]);
  const text = JSON.stringify(sealed);
  ok(!/1FTEW1EG0HKA00001|14000|Test Auto/.test(text), 'the sealed file shows no VIN, retail or auction name');
  const oa = await AL.open(sealed, a.pair, a.code), ob = await AL.open(sealed, b.pair, b.code);
  ok(oa && ob && oa.sales[0].trucks.length === 2 && JSON.stringify(oa) === JSON.stringify(ob), 'each phone it was sealed for opens the same list');
  ok((await AL.open(sealed, c.pair, c.code)) === null, 'a phone it wasn\u2019t sealed for gets nothing');
  const bad = JSON.parse(text); bad.data = bad.data.slice(0, -4) + (bad.data.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA');
  let threw = false; try { await AL.open(bad, a.pair, a.code); } catch (e) { threw = true; }
  ok(threw, 'a changed file won\u2019t open (no wrong numbers from a damaged or altered file)');
  let readable = true; try { await require('crypto').webcrypto.subtle.exportKey('jwk', a.pair.privateKey); } catch (e) { readable = false; }
  ok(!readable, 'the phone\u2019s private key can\u2019t be read out, even by the app');

  console.log('\nauction lists: keeping and matching');
  ok(AL.count(AL.prune(LIST, new Date('2027-01-06T12:00:00').getTime())) === 2, 'kept through a week after the sale date');
  ok(AL.count(AL.prune(LIST, new Date('2027-01-07T12:00:00').getTime())) === 0, 'dropped after that by itself');
  const t = AL.find(LIST, '1FTEW1EG0HKA00001');
  ok(t && t.retail === 14000 && t.auction === 'Test Auto Auction' && t.fees === FEES, 'a scanned VIN finds its truck, retail, auction and fee scale');
  ok(AL.find(LIST, 'EG0HKA00001') && !AL.find(LIST, '1FTEW1EG0HKA00009'), 'a partial VIN read matches on the last 8; a different truck doesn\u2019t');

  console.log('\nauction lists: buy fee and the bid that fits');
  ok(AL.feeAt(FEES, 4999).fee === 120 && AL.feeAt(FEES, 5000).fee === 220 && AL.feeAt(FEES, 12000).est, 'fee from the band the price falls in, plus add-ons; a band with no bill behind it is an estimate');
  const w = AL.bidWithFee(10000, FEES);
  ok(w.bid === 9775 && w.fee === 220 && w.bid + w.fee <= 10000, 'bid + its own fee fits under the room: ' + w.bid + ' + ' + w.fee);
  const w2 = AL.bidWithFee(10300, FEES);
  ok(w2.bid + w2.fee <= 10300 && w2.bid === 9975, 'right under a fee step it stays below the step (' + w2.bid + ' + ' + w2.fee + ')');

  console.log('\nauction lists: paste');
  const p = AL.parsePaste('vin,miles,retail,lane,notes\n1FTEW1EG0HKA00001,"120,000",14000,12,clean\nnot-a-vin,1,1', { auction: 'Test Auto Auction', sale: '2026-12-30' });
  ok(AL.count(p) === 1 && p.sales[0].trucks[0].miles === 120000 && p.sales[0].trucks[0].retail === 14000, 'CSV paste: header row, quoted miles, bad rows skipped');
  const m = AL.merge(LIST, { updated: 'x', sales: [{ auction: 'Other', sale: '2026-12-31', trucks: [{ vin: '1FTEW1EG0HKA00003', retail: 1 }] }] });
  ok(AL.count(m) === 3, 'a pasted list adds to the one on the phone (same auction and date replaces it)');
}
module.exports = async () => { await main(); return failed; };
if (require.main === module) main().then(() => { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); });
