// The bride agreement (apps-script/src/Agreement.js) against the staging backend and SignWell's test
// mode (documents that bind nobody and cost nothing). Scenario IDs: tests/e2e/PLAN.md §4 (K).
// SignWell's own signing page is not automated: the suite forces a document's status through the
// staging test hook, which runs the webhook's path (GET the document, act on its status).
import { expect, test } from '@playwright/test';
import { addDays, bookingEvents, mailbox, randomPhone, waitFor, webApp } from './lib/backend';
import { e2e, runTag, staging as cfg } from './lib/env';
import { fileBase } from './lib/slots';
import { agreementScenarioDates } from './lib/brideDates.js';

const api = webApp(cfg);
const base = fileBase('agreement.spec.ts');
/** K1's and K2's weddings and K2's couple night: regular bride packages, off Fridays and holiday eves (brideDates.js). */
const dates = () => agreementScenarioDates(base);

/**
 * Runs `fn` with a list for the SignWell test documents it makes, and purges them afterwards, pass or
 * fail, with the signed copies the server saved on staging (it takes no Drive ID from us). The
 * bookings go with the global teardown.
 */
async function withPurge(fn: (made: { docIds: string[] }) => Promise<void>) {
  const made = { docIds: [] as string[] };
  try {
    await fn(made);
  } finally {
    await api.agreement('purge', made);
  }
}

/** A bride package booked by phone: two nights, the wedding on the second (validateBlock). */
async function phoneBrideBooking(who: string, stayType: string, start: string, end: string, email: string) {
  const name = `${runTag} ${who}`;
  const r = await api.console('block', { args: { kind: 'phone', start, end, stayType, name, phone: randomPhone(), email, adults: 2, participants: 3, price: 2650 } });
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, result: 'booked' });
  return { id: r.id as string, name };
}

test('K1: a bride agreement is previewed, sent with the link by email (never stored in the mailbox), signed, saved and emailed back', () => withPurge(async ({ docIds }) => {
  const wedding = dates().k1Wedding;
  const b = await phoneBrideBooking('הסכם כלה', 'bride_night_day', addDays(wedding, -1), addDays(wedding, 1), e2e.guestA.email);
  const status = await api.console('agreementStatus', { id: b.id });
  expect(status, JSON.stringify(status)).toMatchObject({ ok: true, eligible: true, agreement: { state: 'none' } });
  const preview = await api.console('agreementPreview', { id: b.id });
  expect(preview, JSON.stringify(preview)).toMatchObject({ ok: true, line: 'bride_night_day', exit: { time: '16:00' }, email: 'yes' });

  const sent = await api.console('agreementSend', { id: b.id, args: { requestId: `${runTag}-a1`.replace(/[^\w-]/g, '') } });
  expect(sent.ok, JSON.stringify(sent)).toBe(true);
  const waiting = await waitFor('the agreement waiting for the bride', async () => {
    const s = await api.agreement('state', { id: b.id });
    return s.state === 'waiting' ? s : undefined;
  }, 120_000, 5_000);
  docIds.push(waiting.docId);
  expect(waiting).toMatchObject({ invite: 'emailed', hasHash: true });
  // The invitation: the link is replaced in the staging capture; no price, no terms.
  const [invite] = await mailbox(cfg, b.name, (m) => m.subject.includes('לחתימה'));
  expect(invite.text).toContain('[link]');
  expect(invite.text + invite.html).not.toMatch(/signwell\.com\/docs\//);
  expect(invite.text).not.toMatch(/₪|2650|ביטול/);

  // Viewed, then completed, through the webhook's path.
  expect(await api.agreement('webhook', { docId: waiting.docId, status: 'Viewed' })).toMatchObject({ ok: true });
  expect((await api.agreement('state', { id: b.id })).state).toBe('viewed');
  expect(await api.agreement('webhook', { docId: waiting.docId, status: 'Completed' })).toMatchObject({ ok: true });
  const done = await api.agreement('state', { id: b.id });
  expect(done.state).toBe('completed');
  expect(done.signedFileId).toBeTruthy();
  const [copy] = await mailbox(cfg, b.name, (m) => m.subject.includes('החתום'));
  expect(copy.attachments?.[0]?.size).toBeGreaterThan(0);
  const pdf = await api.console('agreementPdf', { id: b.id });
  expect(pdf.ok).toBe(true);
  expect(Buffer.from(pdf.base64, 'base64').subarray(0, 4).toString()).toBe('%PDF');
  // A duplicate completed event changes nothing and emails nobody again.
  await api.agreement('webhook', { docId: waiting.docId, status: 'Completed' });
  expect(await mailbox(cfg, b.name, (m) => m.subject.includes('החתום'))).toHaveLength(1);

  // Cancelling the booking keeps the signed agreement.
  const cancelled = await api.console('cancelBooking', { id: b.id, args: { by: 'guest', notify: false, reason: `${runTag} K1`, requestId: `${runTag}-a1c`.replace(/[^\w-]/g, '') } });
  expect(cancelled.ok, JSON.stringify(cancelled)).toBe(true);
  expect((await bookingEvents(cfg, b.name)).length).toBe(0);
}));

test('K2: without an email the owner gets a WhatsApp link; cancelling the agreement deletes the document; a couple stay has none', () => withPurge(async ({ docIds }) => {
  const wedding = dates().k2Wedding;
  const b = await phoneBrideBooking('הסכם בלי מייל', 'bride_day', addDays(wedding, -1), addDays(wedding, 1), '');
  const sent = await api.console('agreementSend', { id: b.id, args: { requestId: `${runTag}-a2`.replace(/[^\w-]/g, '') } });
  expect(sent.ok, JSON.stringify(sent)).toBe(true);
  const waiting = await waitFor('the agreement waiting', async () => {
    const s = await api.agreement('state', { id: b.id });
    return s.state === 'waiting' ? s : undefined;
  }, 120_000, 5_000);
  docIds.push(waiting.docId);
  expect(waiting.invite).toBe('whatsapp_pending');
  const resend = await api.console('agreementResend', { id: b.id, args: { requestId: `${runTag}-a2r`.replace(/[^\w-]/g, '') } });
  expect(resend).toMatchObject({ ok: true, emailed: false });
  expect(resend.whatsapp).toMatch(/^https:\/\/wa\.me\//);
  expect(await api.console('agreementWhatsappSent', { id: b.id })).toMatchObject({ ok: true });
  expect((await api.agreement('state', { id: b.id })).invite).toBe('whatsapp_sent');
  const cancel = await api.console('agreementCancel', { id: b.id, args: { requestId: `${runTag}-a2c`.replace(/[^\w-]/g, '') } });
  expect(cancel).toMatchObject({ ok: true, state: 'cancelled' });
  // The webhook that follows our own delete finds the document gone and changes nothing.
  expect((await api.agreement('webhook', { docId: waiting.docId })).ok).toBe(false);

  const night = dates().coupleNight;
  const couple = await api.console('block', { args: { kind: 'phone', start: night, end: addDays(night, 1), stayType: 'couple', name: `${runTag} זוג`, phone: randomPhone(), email: '', adults: 2, price: 900 } });
  expect(couple, JSON.stringify(couple)).toMatchObject({ ok: true, result: 'booked' });
  expect((await api.console('agreementStatus', { id: couple.id })).why).toBe('no_agreement_for_type');
}));
