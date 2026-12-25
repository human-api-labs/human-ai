import { fail, validateOrder, applyCapture } from './domain.js';

const mode = process.env.PAYPAL_MODE || 'disabled';
const testing = process.env.NODE_ENV === 'test' && !!process.env.PAYPAL_TEST_API_URL;
const base = testing ? process.env.PAYPAL_TEST_API_URL : mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
const publicUrl = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const configured = ['sandbox', 'live'].includes(mode) && !!process.env.PAYPAL_CLIENT_ID && !!process.env.PAYPAL_CLIENT_SECRET && !!process.env.PAYPAL_WEBHOOK_ID && (mode !== 'live' || process.env.PAYPAL_LIVE_ENABLED === 'true');
let cachedToken;
export const paymentConfig = () => ({ provider: 'paypal', enabled: configured, environment: mode, crypto_enabled: false, requires_buyer_approval: true });
function requireConfig() { if (!configured) fail(503, 'paypal_not_configured'); }
async function accessToken() {
  requireConfig();
  if (cachedToken?.expires > Date.now()) return cachedToken.value;
  const r = await fetch(base + '/v1/oauth2/token', { method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(process.env.PAYPAL_CLIENT_ID + ':' + process.env.PAYPAL_CLIENT_SECRET).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(10000) });
  if (!r.ok) fail(502, 'paypal_authentication_failed');
  const data = await r.json();
  if (!data.access_token) fail(502, 'paypal_authentication_failed');
  cachedToken = { value: data.access_token, expires: Date.now() + Math.max(0, Number(data.expires_in) - 60) * 1000 };
  return cachedToken.value;
}
async function api(path, { method = 'GET', body, requestId } = {}) {
  const token = await accessToken();
  const r = await fetch(base + path, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
  const data = await r.json();
  if (!r.ok) fail(502, 'paypal_request_failed');
  return data;
}
export async function createOrder(task) {
  requireConfig();
  if (task.payment?.order_id) return task.payment;
  const order = await api('/v2/checkout/orders', { method: 'POST', requestId: task.offer.id, body: {
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: task.id, custom_id: `${task.id}:${task.offer.id}`, invoice_id: task.offer.id, description: task.offer.scope.slice(0, 120), amount: { currency_code: task.offer.currency, value: task.offer.amount } }],
    payment_source: { paypal: { experience_context: { user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: `${publicUrl}/${task.locale === 'en' ? 'request' : 'auftrag'}?task=${task.id}&payment=return`, cancel_url: `${publicUrl}/${task.locale === 'en' ? 'request' : 'auftrag'}?task=${task.id}&payment=cancel` } } }
  } });
  const approval = order.links?.find(link => ['payer-action', 'approve'].includes(link.rel))?.href;
  const url = approval && new URL(approval);
  const expectedHost = mode === 'live' ? 'www.paypal.com' : 'www.sandbox.paypal.com';
  if (!order.id || !url || url.protocol !== 'https:' || url.hostname !== expectedHost) fail(502, 'invalid_paypal_approval_url');
  task.payment = { provider: 'paypal', environment: mode, status: 'awaiting_approval', order_id: order.id, approval_url: url.href, created_at: new Date().toISOString() };
  return task.payment;
}
export async function reconcile(task, { capture = false } = {}) {
  requireConfig();
  if (!task.payment?.order_id || !/^[A-Za-z0-9]+$/.test(task.payment.order_id)) fail(409, 'payment_not_started');
  const path = '/v2/checkout/orders/' + task.payment.order_id;
  let order = await api(path);
  validateOrder(task, order);
  if (capture && order.status === 'APPROVED') {
    await api(path + '/capture', { method: 'POST', body: {}, requestId: task.offer.id + '-capture' });
    order = await api(path);
    validateOrder(task, order);
  }
  const captures = order.purchase_units[0].payments?.captures || [];
  if (captures.length > 1) fail(502, 'unexpected_capture_count');
  if (captures.length === 1) {
    const actual = await api('/v2/payments/captures/' + encodeURIComponent(captures[0].id));
    if (actual.supplementary_data?.related_ids?.order_id && actual.supplementary_data.related_ids.order_id !== task.payment.order_id) fail(502, 'capture_order_mismatch');
    applyCapture(task, actual, mode);
  }
  return task.payment;
}
export async function verifyWebhook(headers, event) {
  requireConfig();
  const names = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'];
  if (names.some(name => typeof headers[name] !== 'string')) fail(400, 'webhook_headers_required');
  const cert = new URL(headers['paypal-cert-url']);
  const hosts = mode === 'live' ? ['api.paypal.com', 'api-m.paypal.com'] : ['api.sandbox.paypal.com', 'api-m.sandbox.paypal.com'];
  if (cert.protocol !== 'https:' || !hosts.includes(cert.hostname) || !cert.pathname.startsWith('/v1/notifications/certs/')) fail(400, 'invalid_webhook_certificate_url');
  const result = await api('/v1/notifications/verify-webhook-signature', { method: 'POST', body: { auth_algo: headers['paypal-auth-algo'], cert_url: headers['paypal-cert-url'], transmission_id: headers['paypal-transmission-id'], transmission_sig: headers['paypal-transmission-sig'], transmission_time: headers['paypal-transmission-time'], webhook_id: process.env.PAYPAL_WEBHOOK_ID, webhook_event: event } });
  if (result.verification_status !== 'SUCCESS') fail(401, 'invalid_webhook_signature');
}
