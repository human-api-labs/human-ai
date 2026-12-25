import { randomBytes, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export class AppError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
export const fail = (status, code) => { throw new AppError(status, code); };
export const requestSchema = z.object({
  task: z.string().trim().min(1).max(10000),
  location: z.string().max(500).optional(), deadline: z.string().max(100).optional(),
  budget: z.object({ amount: z.number().nonnegative().finite(), currency: z.string().length(3) }).optional(),
  requirements: z.array(z.string().max(1000)).max(30).optional(),
  discovery_source: z.string().max(500).optional(),
  use_case: z.enum(['photo', 'verification', 'custom']).optional(),
  locale: z.enum(['de', 'en']).optional()
});
export const offerSchema = z.object({
  scope: z.string().trim().min(5).max(10000),
  amount: z.string().regex(/^(0|[1-9]\d{0,6})\.\d{2}$/),
  currency: z.enum(['EUR', 'USD', 'GBP']),
  expires_at: z.string().datetime({ offset: true }),
  delivery: z.string().trim().min(1).max(1000),
  terms: z.string().trim().min(1).max(5000),
  costs_included: z.literal(true)
});
export function minorUnits(value) {
  if (!/^(0|[1-9]\d{0,6})\.\d{2}$/.test(value)) fail(400, 'invalid_amount');
  const [whole, fraction] = value.split('.');
  return Number(whole) * 100 + Number(fraction);
}
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
export function newAccess() {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: tokenHash(token) };
}
export function checkAccess(task, token) {
  if (typeof token !== 'string' || token.length > 200 || !task?.access_hash) fail(401, 'task_access_required');
  const actual = Buffer.from(tokenHash(token), 'hex');
  const expected = Buffer.from(task.access_hash, 'hex');
  if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) fail(401, 'task_access_required');
}
export function view(task, { admin = false } = {}) {
  const { access_hash, operator_review, ...safe } = task;
  return admin ? { ...safe, ...(operator_review ? { operator_review } : {}) } : safe;
}
export function makeOffer(input, now = Date.now()) {
  const value = offerSchema.parse(input);
  if (minorUnits(value.amount) < 1) fail(400, 'offer_price_must_be_positive');
  if (Date.parse(value.expires_at) <= now) fail(400, 'offer_expiry_must_be_future');
  return { ...value, id: randomUUID(), amount_minor: minorUnits(value.amount), created_at: new Date(now).toISOString() };
}
export function requireOffer(task, id, { unexpired = true } = {}) {
  if (!task.offer || task.offer.id !== id) fail(409, 'offer_changed');
  if (unexpired && Date.parse(task.offer.expires_at) <= Date.now()) fail(409, 'offer_expired');
  return task.offer;
}
export function validateOrder(task, order) {
  const units = order.purchase_units;
  const unit = units?.[0];
  if (units?.length !== 1 || unit.custom_id !== `${task.id}:${task.offer.id}` ||
      unit.invoice_id !== task.offer.id || unit.amount?.currency_code !== task.offer.currency ||
      minorUnits(unit.amount?.value || '') !== task.offer.amount_minor) fail(502, 'payment_details_mismatch');
  return unit;
}
export function applyCapture(task, capture, environment) {
  if (capture.amount?.currency_code !== task.offer.currency || minorUnits(capture.amount?.value || '') !== task.offer.amount_minor) fail(502, 'capture_amount_mismatch');
  const statuses = { COMPLETED: environment === 'live' ? 'paid' : 'sandbox_paid', PENDING: 'pending', REFUNDED: 'refunded', PARTIALLY_REFUNDED: 'partially_refunded', DECLINED: 'failed', FAILED: 'failed' };
  const status = statuses[capture.status] || 'pending';
  task.payment = { ...task.payment, status, capture_id: capture.id, verified_at: new Date().toISOString() };
  if (status === 'paid' && task.status === 'awaiting_payment') task.status = 'accepted';
  else if (status === 'sandbox_paid' && task.status === 'awaiting_payment') task.status = 'payment_tested';
  else if (['refunded', 'partially_refunded', 'failed'].includes(status) && task.status === 'accepted') task.status = 'payment_review';
  return task;
}
