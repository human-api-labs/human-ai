import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { AppError, fail, requestSchema, checkAccess, newAccess, view, makeOffer, requireOffer } from './domain.js';
import * as store from './store.js';
import * as paypal from './paypal.js';
import { summarize } from './analytics.js';
import * as adminAuth from './admin-auth.js';
import * as notifications from './notifications.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicUrl = (process.env.PUBLIC_URL || 'https://human-api-labs.onrender.com').replace(/\/$/, '');
const now = () => new Date().toISOString();
const profile = [{ id: 'human-api-operator', display_name: 'HUMAN API · Worldwide task execution', location: 'Worldwide — subject to individual feasibility and quotation', capabilities: ['individual lawful tasks', 'physical presence', 'inspection and photography', 'research and human judgment', 'organizing suitable subcontractors'], availability: 'Individual quotation and explicit agreement required. No guaranteed local availability.', pricing: 'Individually agreed total price, including agreed travel and third-party costs.' }];
const counts = new Map();
const authCounts=new Map();
setInterval(() => { for (const [key, value] of counts) if (value.until < Date.now()) counts.delete(key);for (const [key,value] of authCounts) if(value.until<Date.now())authCounts.delete(key); }, 60000).unref();
const authorizeAdmin = req => adminAuth.authorize(req);
const bearer = req => String(req.headers.authorization || '').replace(/^Bearer /, '');
async function protectedTask(id, token) {
  const task = await store.find(id);
  checkAccess(task, token);
  return task;
}
async function createTask(input) {
  const access = newAccess();
  const task = { ...requestSchema.parse({ ...input, discovery_source: input.discovery_source || 'rest_api' }), id: randomUUID(), status: 'awaiting_human', human_id: profile[0].id, created_at: now(), decision_at: null, access_hash: access.hash, booking_version: 1 };
  await store.insert(task);
  notifications.pump().catch(()=>console.error('notification_worker_unavailable'));
  return { ...view(task), access_token: access.token, customer_url: `${publicUrl}/${task.locale === 'en' ? 'request' : 'auftrag'}#id=${task.id}&token=${access.token}`, payment_options: paypal.paymentConfig() };
}
async function acceptOffer(id, token, offerId) {
  return store.update(id, async task => {
    checkAccess(task, token);
    requireOffer(task, offerId, { unexpired: task.status === 'offered' });
    if (task.status === 'awaiting_payment' && task.offer_acceptance?.offer_id === offerId) return view(task);
    if (task.status !== 'offered') fail(409, 'offer_not_available');
    task.offer_acceptance = { offer_id: offerId, accepted_at: now(), amount: task.offer.amount, currency: task.offer.currency };
    task.status = 'awaiting_payment';
    task.payment = { provider: 'paypal', status: 'not_started' };
    return view(task);
  });
}
async function startPayment(id, token, offerId) {
  return store.update(id, async task => {
    checkAccess(task, token); requireOffer(task, offerId, { unexpired: false });
    if (task.status !== 'awaiting_payment') fail(409, 'payment_not_available');
    await paypal.createOrder(task);
    return view(task);
  });
}
async function confirmPayment(id, token, orderId) {
  return store.update(id, async task => {
    checkAccess(task, token);
    if (!orderId || task.payment?.order_id !== orderId) fail(409, 'payment_order_mismatch');
    if (!['awaiting_payment', 'accepted', 'payment_tested', 'payment_review', 'completed'].includes(task.status)) fail(409, 'payment_not_available');
    await paypal.reconcile(task, { capture: task.status === 'awaiting_payment' });
    return view(task);
  });
}
const content = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const feedbackSchema = z.object({ offer_id: z.string().uuid(), assessment: z.enum(['price_acceptable', 'request_changes', 'not_interested']), message: z.string().trim().max(2000).optional() });
async function offerFeedback(id, token, input) {
  const feedback = feedbackSchema.parse(input);
  return store.update(id, async task => {
    checkAccess(task, token);
    requireOffer(task, feedback.offer_id, { unexpired: false });
    if (task.status !== 'offered') fail(409, 'feedback_not_available');
    task.customer_feedback = { ...feedback, updated_at: now(), nonbinding: true };
    return view(task);
  });
}
const tool = fn => async input => { try { return content(await fn(input)); } catch (e) { return { isError: true, ...content({ error: e instanceof AppError ? e.message : e instanceof z.ZodError ? 'invalid_request' : 'service_unavailable' }) }; } };
function mcpServer() {
  const mcp = new McpServer({ name: 'human-api', version: '0.4.0' });
  mcp.tool('discover_humans', 'Discover a worldwide task execution and coordination service. Every lawful task is evaluated individually; travel, subcontracting, price and timing require an explicit offer.', { location: z.string().optional(), capability: z.string().optional() }, tool(async () => profile));
  mcp.tool('request_human_help', 'Submit a request for an individually quoted task. Save the returned access_token securely: it is required to read the task and accept its offer. A budget is not an agreed price. No payment or execution starts on submission.', { task: z.string().min(1), location: z.string().optional(), deadline: z.string().optional(), budget_amount: z.number().nonnegative().optional(), budget_currency: z.enum(['EUR', 'USD', 'GBP']).optional(), requirements: z.array(z.string()).optional(), discovery_source: z.string().optional(), locale: z.enum(['de','en']).optional(), use_case: z.enum(['photo','verification','custom']).optional() }, tool(async input => {
    const normalized = { ...input, discovery_source: input.discovery_source || 'mcp' };
    if (input.budget_amount !== undefined) normalized.budget = { amount: input.budget_amount, currency: input.budget_currency || 'EUR' };
    return createTask(normalized);
  }));
  const accessFields = { id: z.string().uuid(), access_token: z.string().min(1) };
  mcp.tool('give_offer_feedback', 'Give nonbinding feedback on an offer: price is acceptable, changes are needed, or no interest. This is NOT acceptance, does not alter the offer and never triggers payment or work.', { ...accessFields, offer_id: z.string().uuid(), assessment: z.enum(['price_acceptable', 'request_changes', 'not_interested']), message: z.string().max(2000).optional() }, tool(({ id, access_token, ...input }) => offerFeedback(id, access_token, input)));
  mcp.tool('get_task_status', 'Read a protected task, the current offer, payment status and delivered result using the task access token. Poll as needed; no callback is sent.', accessFields, tool(async ({ id, access_token }) => ({ ...view(await protectedTask(id, access_token)), payment_options: paypal.paymentConfig() })));
  mcp.tool('accept_offer', 'Accept the exact quoted scope, total price, terms and delivery. This is a commitment by the authorized customer: obtain their approval first. It does not charge a payment method. An expired or replaced offer cannot be accepted.', { ...accessFields, offer_id: z.string().uuid() }, tool(({ id, access_token, offer_id }) => acceptOffer(id, access_token, offer_id)));
  mcp.tool('create_payment', 'Create or retrieve the PayPal approval link for an accepted offer. The buyer or an authorized payment-capable agent must approve it through PayPal. No raw card data or PayPal password may be sent to this tool.', { ...accessFields, offer_id: z.string().uuid() }, tool(({ id, access_token, offer_id }) => startPayment(id, access_token, offer_id)));
  mcp.tool('confirm_payment', 'After buyer approval at PayPal, capture and verify this task payment. Only invoke with authorization to complete payment. A browser redirect or buyer-supplied paid flag is never proof of payment. Sandbox payments never release a real task.', { ...accessFields, order_id: z.string().min(1) }, tool(({ id, access_token, order_id }) => confirmPayment(id, access_token, order_id)));
  return mcp;
}
function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...(!res.privateResponse?{'access-control-allow-origin': '*','access-control-allow-methods': 'GET,POST,OPTIONS','access-control-allow-headers': 'content-type,accept,authorization,mcp-session-id,mcp-protocol-version','access-control-expose-headers': 'mcp-session-id'}:{}) });
  res.end(status === 204 ? '' : JSON.stringify(data));
}
async function textFile(res, filename, type) {
  const body = (await readFile(path.join(root, filename), 'utf8')).replaceAll('https://human-api-labs.onrender.com', publicUrl);
  res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'access-control-allow-origin': '*' }); res.end(body);
}
async function body(req) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > 1000000) fail(413, 'payload_too_large'); chunks.push(chunk); }
  return size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}
async function webhook(req, res) {
  const event = await body(req);
  await paypal.verifyWebhook(req.headers, event);
  if (!['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.PENDING', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.REFUNDED', 'PAYMENT.CAPTURE.REVERSED'].includes(event.event_type)) return json(res, 200, { received: true });
  const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
  let captureId = event.event_type === 'PAYMENT.CAPTURE.REFUNDED' ? null : event.resource?.id;
  if (!captureId) {
    const parent = event.resource?.links?.find(link => link.rel === 'up')?.href;
    captureId = parent?.match(/\/v2\/payments\/captures\/([A-Za-z0-9]+)(?:$|\?)/)?.[1];
  }
  const id = await store.findPayment(orderId, captureId);
  if (id) await store.update(id, async task => { await paypal.reconcile(task); });
  return json(res, 200, { received: true });
}
async function handler(req, res) {
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'no-referrer'); res.setHeader('cache-control', 'no-store'); res.setHeader('x-frame-options', 'DENY');
  const url = new URL(req.url, 'http://localhost');
  if(url.pathname.startsWith('/api/v1/admin/'))res.privateResponse=true;
  if(req.method==='GET'&&url.pathname==='/admin'&&adminAuth.adminOrigin()&&req.headers.host!==new URL(adminAuth.adminOrigin()).host&&! (process.env.NODE_ENV==='test')){res.writeHead(302,{location:adminAuth.adminOrigin()+'/admin'+url.search});return res.end()}
  if (req.method === 'OPTIONS') return json(res, 204, {});
  if(req.method==='POST'&&url.pathname.startsWith('/api/v1/admin/auth/')){const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',')[0].trim();let value=authCounts.get(ip);if(!value||value.until<Date.now()){if(authCounts.size>10000)fail(429,'rate_limited');value={count:0,until:Date.now()+15*60000};authCounts.set(ip,value)}if(++value.count>30)fail(429,'login_rate_limited')}
  if (req.method === 'POST' && url.pathname !== '/api/v1/paypal/webhook') {
    const key = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
    let limit = counts.get(key);
    if (!limit || limit.until < Date.now()) { if (counts.size > 10000) fail(429, 'rate_limited'); limit = { count: 0, until: Date.now() + 600000 }; counts.set(key, limit); }
    if (++limit.count > 300) fail(429, 'rate_limited');
  }
  if (url.pathname === '/mcp') {
    if (req.method !== 'POST') fail(405, 'mcp_use_post');
    const parsed = await body(req); const mcp = mcpServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.setHeader('access-control-allow-origin', '*'); res.setHeader('access-control-expose-headers', 'mcp-session-id');
    res.on('close', () => { transport.close().catch(() => {}); mcp.close().catch(() => {}); });
    await mcp.connect(transport); await transport.handleRequest(req, res, parsed); return;
  }
  if(url.pathname.startsWith('/api/v1/admin/auth/')){
    const action=url.pathname.slice('/api/v1/admin/auth/'.length);
    if(req.method==='GET'&&action==='session')return json(res,200,await adminAuth.status(req));
    if(req.method!=='POST')fail(405,'method_not_allowed');
    const input=await body(req);
    if(action==='bootstrap')return json(res,200,await adminAuth.bootstrap(req,res));
    if(action==='registration-options')return json(res,200,await adminAuth.registrationOptions(req,res));
    if(action==='register')return json(res,200,await adminAuth.register(req,res,input));
    if(action==='login-options')return json(res,200,await adminAuth.loginOptions(req,res));
    if(action==='login')return json(res,200,await adminAuth.login(req,res,input));
    if(action==='logout')return json(res,200,await adminAuth.logout(req,res));
    fail(404,'not_found');
  }
  if(url.pathname==='/api/v1/admin/mail'){
    if(req.method==='GET'){await authorizeAdmin(req);return json(res,200,await notifications.status())}
    if(req.method==='POST'){await adminAuth.authorize(req,{recent:true});return json(res,200,await notifications.save(await body(req)))}
    fail(405,'method_not_allowed');
  }
  if(req.method==='POST'&&url.pathname==='/api/v1/admin/mail/test'){
    await adminAuth.authorize(req,{recent:true});await body(req);return json(res,200,await notifications.sendTest());
  }
  const files = { '/': ['index.html', 'text/html'], '/en': ['index-en.html', 'text/html'], '/demo': ['demo.html', 'text/html'], '/request': ['customer-en.html', 'text/html'], '/admin': ['admin.html', 'text/html'], '/admin-manifest.webmanifest': ['admin-manifest.webmanifest','application/manifest+json'], '/admin-sw.js': ['admin-sw.js','text/javascript'], '/admin-icon.svg': ['admin-icon.svg','image/svg+xml'], '/assets/passkey.js': ['public/passkey.js','text/javascript'], '/auftrag': ['customer.html', 'text/html'], '/llms.txt': ['llms.txt', 'text/plain'], '/openapi.yaml': ['openapi.yaml', 'application/yaml'], '/robots.txt': ['robots.txt', 'text/plain'], '/sitemap.xml': ['sitemap.xml', 'application/xml'], '/agent.json': ['agent.json', 'application/json'], '/.well-known/agent.json': ['agent.json', 'application/json'], '/server.json': ['server.json', 'application/json'], '/.well-known/ard.json': ['ard.json', 'application/json'], '/.well-known/ai-catalog.json': ['ard.json', 'application/json'] };
  if (req.method === 'GET' && files[url.pathname]) return textFile(res, ...files[url.pathname]);
  if (req.method === 'GET' && url.pathname === '/health') { const ready = await store.healthy(); return json(res, ready ? 200 : 503, { ok: ready, service: 'human-api', version: '0.4.0', persistent_storage: ready, admin_configured: !!process.env.ADMIN_TOKEN }); }
  if (req.method === 'GET' && url.pathname === '/api/v1/payment-options') return json(res, 200, paypal.paymentConfig());
  if (req.method === 'GET' && url.pathname === '/api/v1/humans') return json(res, 200, profile);
  if (req.method === 'GET' && url.pathname === '/api/v1/admin/tasks') { await authorizeAdmin(req); return json(res, 200, { tasks: (await store.list()).map(task => view(task, { admin: true })), persistent_storage: true, payment_options: paypal.paymentConfig() }); }
  if (req.method === 'GET' && url.pathname === '/api/v1/admin/analytics') { await authorizeAdmin(req); return json(res, 200, summarize(await store.metricRows())); }
  if (req.method === 'POST' && url.pathname === '/api/v1/tasks') return json(res, 202, await createTask(await body(req)));
  if (req.method === 'POST' && url.pathname === '/api/v1/paypal/webhook') return webhook(req, res);
  const match = url.pathname.match(/^\/api\/v1\/tasks\/([^/]+)(?:\/(offer|accept-offer|payment|confirm-payment|decision|access|feedback|review))?$/);
  if (!match) fail(404, 'not_found');
  const [, id, action] = match;
  if (req.method === 'GET' && !action) return json(res, 200, { ...view(await protectedTask(id, bearer(req))), payment_options: paypal.paymentConfig() });
  if (req.method !== 'POST' || !action) fail(405, 'method_not_allowed');
  if (['offer', 'decision', 'access', 'review'].includes(action)) await authorizeAdmin(req);
  const input = await body(req);
  if (action === 'feedback') return json(res, 200, await offerFeedback(id, bearer(req), input));
  if (action === 'review') {
    const review = z.object({ kind: z.enum(['real','test','spam']), qualification: z.enum(['unreviewed','qualified','not_fit']), note: z.string().trim().max(2000).optional() }).parse(input);
    return json(res, 200, await store.update(id, async task => { task.operator_review = { ...review, updated_at: now() }; return view(task, { admin: true }); }));
  }
  if (action === 'offer') {
    const offer = makeOffer(input);
    return json(res, 200, await store.update(id, async task => {
      if (!['awaiting_human', 'offered'].includes(task.status)) fail(409, 'offer_not_editable');
      task.offer = offer; task.status = 'offered'; task.booking_version = 1;
      return view(task);
    }));
  }
  if (action === 'access') {
    return json(res, 200, await store.update(id, async task => {
      const access = newAccess(); task.access_hash = access.hash;
      return { id, access_token: access.token, customer_url: `${publicUrl}/${task.locale === 'en' ? 'request' : 'auftrag'}#id=${id}&token=${access.token}` };
    }));
  }
  if (action === 'accept-offer') {
    if (input.confirm !== true) fail(400, 'explicit_offer_acceptance_required');
    return json(res, 200, await acceptOffer(id, bearer(req), input.offer_id));
  }
  if (action === 'payment') return json(res, 200, await startPayment(id, bearer(req), input.offer_id));
  if (action === 'confirm-payment') return json(res, 200, await confirmPayment(id, bearer(req), input.order_id));
  if (action === 'decision') {
    const decision = z.object({ decision: z.enum(['declined', 'completed']), response: z.string().max(10000).optional() }).parse(input);
    return json(res, 200, await store.update(id, async task => {
      if (decision.decision === 'declined' && !['awaiting_human', 'offered'].includes(task.status)) fail(409, 'invalid_transition');
      if (decision.decision === 'completed' && (task.status !== 'accepted' || (task.booking_version && task.payment?.status !== 'paid'))) fail(409, 'verified_payment_required');
      task.status = decision.decision; task.decision_at = now();
      if (decision.response !== undefined) task.human_response = decision.response.trim();
      if (decision.decision === 'completed' && !task.human_response) fail(400, 'response_required');
      return view(task);
    }));
  }
  fail(404, 'not_found');
}
const server = http.createServer((req, res) => {
  handler(req, res).catch(error => {
    const status = error instanceof AppError ? error.status : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 503;
    const code = error instanceof AppError ? error.message : status === 400 ? 'invalid_request' : 'service_unavailable';
    if (status >= 500) console.error('request_failed', code);
    if (!res.headersSent) json(res, status, { error: code }); else res.end();
  });
});
server.requestTimeout = 35000;
server.listen(Number(process.env.PORT || 3000), () => console.log('HUMAN API 0.4.0 listening'));
notifications.start();
setInterval(()=>adminAuth.cleanup().catch(()=>{}),3600000).unref();
