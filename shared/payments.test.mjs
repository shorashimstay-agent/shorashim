// Payments (P6, docs/private/p6-payments-plan.md): the payment's fields, the rows that count, the
// payment status in its order, the balance and the credit, a cancelled booking's label, and the
// card's price lines for every pricing shape a booking may hold.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cancelledMoney, createPricing, livePayments, money, paidOf, paymentStatus, priceLines, validatePayment, PAYMENT_METHODS } from './rules.js';

const TODAY = '2026-12-15';
const pay = (id, amount, extra = {}) => ({ id, kind: 'payment', amount, ...extra });
const refund = (id, amount) => ({ id, kind: 'refund', amount });
const voids = (id, target) => ({ id, kind: 'void', amount: 0, voids: target });

test('validatePayment: kind, a whole amount 1–100,000, a real day not after today, a known method', () => {
  const good = { kind: 'payment', amount: 500, date: TODAY, method: 'transfer' };
  assert.deepEqual(validatePayment(good, TODAY), { ok: true, errors: {}, payment: good });
  assert.equal(validatePayment({ ...good, amount: '750' }, TODAY).payment.amount, 750, 'digits typed in a field count');
  assert.equal(validatePayment({ ...good, kind: 'refund' }, TODAY).ok, true);
  assert.deepEqual(validatePayment({ ...good, kind: 'void' }, TODAY).errors, { kind: 'invalid' }, 'a void is not entered as a payment');
  assert.deepEqual(validatePayment({ ...good, amount: '' }, TODAY).errors, { amount: 'required' });
  for (const amount of [0, -5, 1.5, 100001, '12a', '1e3', NaN]) assert.deepEqual(validatePayment({ ...good, amount }, TODAY).errors, { amount: 'invalid' }, String(amount));
  assert.equal(validatePayment({ ...good, amount: 100000 }, TODAY).ok, true);
  assert.deepEqual(validatePayment({ ...good, date: '' }, TODAY).errors, { date: 'required' });
  assert.deepEqual(validatePayment({ ...good, date: '2026-02-30' }, TODAY).errors, { date: 'invalid' });
  assert.deepEqual(validatePayment({ ...good, date: '2026-12-16' }, TODAY).errors, { date: 'future' });
  assert.equal(validatePayment({ ...good, date: '2025-01-01' }, TODAY).ok, true, 'the creation check is the server’s');
  assert.deepEqual(validatePayment({ ...good, method: '' }, TODAY).errors, { method: 'required' });
  assert.deepEqual(validatePayment({ ...good, method: 'cheque' }, TODAY).errors, { method: 'invalid' });
  assert.deepEqual(Object.keys(PAYMENT_METHODS), ['cash', 'transfer', 'bit', 'paybox', 'card', 'other']);
  assert.deepEqual(Object.keys(validatePayment({}, TODAY).errors).sort(), ['amount', 'date', 'kind', 'method']);
});

test('money: every status in its order, with an agreed price', () => {
  const price = { amount: 2000, agreed: true };
  assert.deepEqual(money(price, []), { price: 2000, agreed: true, paid: 0, balance: 2000, credit: 0, key: 'waiting', status: 'ממתינה לתשלום', tone: 'warn' });
  assert.deepEqual(money(price, [pay('a', 500)]), { price: 2000, agreed: true, paid: 500, balance: 1500, credit: 0, key: 'deposit', status: 'שולמה מקדמה', tone: 'ota' });
  const full = money(price, [pay('a', 500), pay('b', 1500)]);
  assert.deepEqual([full.paid, full.balance, full.status, full.tone], [2000, 0, 'שולמה במלואה', 'ok'], 'a deposit and a final payment → balance 0, paid in full');
});

test('money: an estimate, no price, a price of 0, overpayment credit', () => {
  const est = money({ amount: 1800, agreed: false }, [pay('a', 300)]);
  assert.deepEqual([est.price, est.agreed, est.status], [1800, false, 'שולמה מקדמה'], 'an estimate is a price, said as one');
  const none = money({ amount: null, agreed: false }, [pay('a', 300)]);
  assert.deepEqual([none.price, none.paid, none.balance, none.status, none.tone], [null, 300, null, 'טרם נקבע מחיר', 'plain'], 'paid is still shown');
  assert.equal(money(null, []).status, 'טרם נקבע מחיר');
  assert.equal(money({ amount: 0, agreed: true }, []).status, 'שולמה במלואה', 'a 100% discount is paid in full');
  const over = money({ amount: 1000, agreed: true }, [pay('a', 1200)]);
  assert.deepEqual([over.balance, over.credit, over.status], [-200, 200, 'שולמה במלואה']);
});

test('money: refunds and voids; a void of a void cancels nothing; duplicate ids count once', () => {
  const price = { amount: 2000, agreed: true };
  assert.equal(money(price, [pay('a', 1000), refund('r', 400)]).paid, 600);
  assert.equal(money(price, [pay('a', 1000), refund('r', 1000)]).status, 'ממתינה לתשלום', 'refunded back to nothing');
  assert.deepEqual([money(price, [pay('a', 500), pay('b', 1500), voids('v', 'b')]).paid, money(price, [pay('a', 500), pay('b', 1500), voids('v', 'b')]).status], [500, 'שולמה מקדמה'], 'a void → back to the deposit');
  assert.equal(money(price, [pay('a', 500), refund('r', 200), voids('v', 'r')]).paid, 500, 'a refund may be voided');
  assert.equal(paidOf([pay('a', 500), voids('v', 'a'), voids('w', 'v')]), 0, 'a void of a void does not bring the payment back');
  assert.equal(paidOf([pay('a', 500), voids('v', 'nope')]), 500);
  assert.equal(paidOf([pay('a', 500), pay('a', 500)]), 500, 'deduplicated by id');
  assert.deepEqual(livePayments([pay('a', 500), voids('v', 'a'), pay('b', 1)]).map((r) => r.id), ['b']);
  assert.deepEqual(paymentStatus(null, 0), { key: 'none', label: 'טרם נקבע מחיר', tone: 'plain' });
});

test('cancelledMoney: credit to return, still owed, settled; an unknown fee and older lines carry no label', () => {
  assert.deepEqual(cancelledMoney(1000, 1500, false), { fee: 1000, paid: 1500, credit: 500, owed: 0, key: 'credit', label: 'זיכוי להחזרה ₪500', tone: 'bad' });
  assert.deepEqual(cancelledMoney(1000, 400, false), { fee: 1000, paid: 400, credit: 0, owed: 600, key: 'owed', label: 'יתרה לגבייה ₪600', tone: 'warn' });
  assert.equal(cancelledMoney(1000, 1000, false).label, 'סגורה');
  assert.equal(cancelledMoney(0, 0, false).label, 'סגורה', 'a free band with nothing paid is closed');
  assert.equal(cancelledMoney(0, 2500, false).label, 'זיכוי להחזרה ₪2,500');
  assert.deepEqual([cancelledMoney(null, 300, false).label, cancelledMoney(null, 300, false).paid], ['', 300], 'דמי ביטול לא ידועים: paid only');
  assert.equal(cancelledMoney(1000, 0, true).label, '', 'a line from before P6 with no payments: fee and paid only');
});

test('priceLines: P5 pricing with a discount: original, discount, final', () => {
  const r = priceLines({ pricing: createPricing(2000, 10), estimate: 2000, consoleBooking: true });
  assert.deepEqual(r.rows.map((x) => [x.label, x.amount]), [['מחיר מקורי', 2000], ['הנחה 10%', 200], ['מחיר סופי', 1800]]);
  assert.deepEqual([r.final, r.agreed], [1800, true]);
  const plain = priceLines({ pricing: createPricing(2000, 0), estimate: 0, consoleBooking: false });
  assert.deepEqual(plain.rows.map((x) => x.key), ['original', 'final'], 'no discount line at 0%');
});

test('priceLines: added nights and services show their parts', () => {
  const pricing = { base: 2750, addedNights: 1050, extras: [{ label: 'ארוחת בוקר', price: 300 }], discountPct: 0, manualPrice: null, final: 4100, agreed: true };
  assert.deepEqual(priceLines({ pricing, estimate: 4100, consoleBooking: true }).rows.map((x) => [x.label, x.amount]), [['מחיר בסיס', 2750], ['תוספת לילות', 1050], ['ארוחת בוקר', 300], ['מחיר מקורי', 4100], ['מחיר סופי', 4100]]);
});

test('priceLines: a manual price: no percentage line, the manual price and the discount it makes; no original without a base', () => {
  const lower = priceLines({ pricing: { base: 900, addedNights: 0, extras: [], discountPct: 10, manualPrice: 750, final: 750, agreed: true }, estimate: 750, consoleBooking: true });
  assert.deepEqual(lower.rows.map((x) => [x.label, x.amount]), [['מחיר מקורי', 900], ['מחיר ידני', 750], ['הנחה (מחיר ידני)', 150], ['מחיר סופי', 750]]);
  const higher = priceLines({ pricing: { base: 900, addedNights: 0, extras: [], discountPct: 0, manualPrice: 1000, final: 1000, agreed: true }, estimate: 1000, consoleBooking: true });
  assert.deepEqual(higher.rows.map((x) => x.key), ['original', 'manual', 'final'], 'a manual price above the original is no discount');
  const noBase = priceLines({ pricing: { base: null, addedNights: 0, extras: [], discountPct: 0, manualPrice: 1200, final: 1200, agreed: true }, estimate: 0, consoleBooking: false });
  assert.deepEqual(noBase.rows.map((x) => [x.label, x.amount]), [['מחיר ידני', 1200], ['מחיר סופי', 1200]]);
});

test('priceLines: an unedited P1 approval, an estimate only, a console price, and no price', () => {
  const p1 = priceLines({ pricing: { manualPrice: 1990, final: 1990, agreed: true }, estimate: 2100, consoleBooking: false });
  assert.deepEqual(p1.rows.map((x) => [x.label, x.amount]), [['מחיר מוסכם', 1990]]);
  const site = priceLines({ pricing: null, estimate: 2100, consoleBooking: false });
  assert.deepEqual([site.rows.map((x) => [x.label, x.amount]), site.agreed], [[['מחיר משוער', 2100]], false], 'every booking at release: the estimate as original and final');
  assert.deepEqual(priceLines({ pricing: null, estimate: 900, consoleBooking: true }).rows.map((x) => x.label), ['מחיר מוסכם']);
  assert.deepEqual(priceLines({ pricing: null, estimate: 0, consoleBooking: false }), { rows: [], final: null, agreed: false });
  assert.deepEqual(priceLines({ pricing: { base: null, addedNights: 0, extras: [], discountPct: 0, manualPrice: null, final: null, agreed: false }, estimate: 0 }).rows, [], 'P5 with no price');
  const free = priceLines({ pricing: createPricing(1000, 100), estimate: 0, consoleBooking: true });
  assert.deepEqual(free.rows.map((x) => [x.key, x.amount]), [['original', 1000], ['discount', 1000], ['final', 0]], 'a 100% discount');
});
