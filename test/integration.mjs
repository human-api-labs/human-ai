import assert from 'node:assert/strict';
const base='http://127.0.0.1:3000',admin={authorization:'Bearer '+process.env.ADMIN_TOKEN};
const post=data=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
async function call(path,options={},headers={}){const r=await fetch(base+path,{...options,headers:{...options.headers,...headers}});return {status:r.status,data:await r.json()}}
async function control(data){await fetch('http://mock:8080/__test/control',post(data))}
if(process.env.TEST_PHASE==='verify'){
 const inbox=await call('/api/v1/admin/tasks',{},admin);assert.equal(inbox.status,200);assert.ok(inbox.data.tasks.some(t=>t.discovery_source==='booking_integration'&&t.payment?.status==='sandbox_paid'));console.log('PASS: protected offers and verified sandbox payment survive restart');process.exit(0);
}
const created=await call('/api/v1/tasks',post({task:'[TEST] Isolated booking workflow',discovery_source:'booking_integration',id:'untrusted',paid:true,locale:'en',use_case:'photo',budget:{amount:5000,currency:'USD'}}));
assert.equal(created.status,202);const t=created.data;assert.notEqual(t.id,'untrusted');assert.ok(t.access_token);assert.equal(t.access_hash,undefined);assert.equal(t.payment,undefined);
const path='/api/v1/tasks/'+t.id,customer={authorization:'Bearer '+t.access_token};
assert.equal((await call(path)).status,401);assert.equal((await call(path,{}, {authorization:'Bearer wrong'})).status,401);assert.equal((await call(path,{},customer)).status,200);
assert.equal((await call('/api/v1/admin/tasks')).status,401);
assert.equal((await call(path+'/decision',post({decision:'completed',response:'forged'}),admin)).status,409);
const terms={scope:'Technical test only, no real-world service',amount:'5000.00',currency:'USD',expires_at:new Date(Date.now()+86400000).toISOString(),delivery:'Test only',terms:'Isolated simulation. No money or real service.',costs_included:true};
assert.equal((await call(path+'/offer',post(terms),customer)).status,401);
const offered=await call(path+'/offer',post(terms),admin);assert.equal(offered.status,200);let offer=offered.data.offer;
assert.equal((await call(path+'/payment',post({offer_id:offer.id}),customer)).status,409);
assert.equal((await call(path+'/accept-offer',post({offer_id:offer.id}),customer)).status,400);
const replacement=await call(path+'/offer',post({...terms,amount:'4500.00'}),admin);assert.equal(replacement.status,200);
assert.equal((await call(path+'/accept-offer',post({offer_id:offer.id,confirm:true}),customer)).status,409);offer=replacement.data.offer;
assert.match(t.customer_url,/\/request#/);
assert.equal((await call('/api/v1/admin/analytics')).status,401);
assert.equal((await call(path+'/review',post({kind:'real',qualification:'qualified',note:'INTERNAL ONLY'}),customer)).status,401);
assert.equal((await call(path+'/review',post({kind:'real',qualification:'qualified',note:'INTERNAL ONLY'}),admin)).status,200);
assert.doesNotMatch(JSON.stringify((await call(path,{},customer)).data),/INTERNAL ONLY|operator_review/);
const feedback=await call(path+'/feedback',post({offer_id:offer.id,assessment:'price_acceptable',message:'Price is suitable in principle.'}),customer);assert.equal(feedback.status,200);assert.equal(feedback.data.status,'offered');assert.equal(feedback.data.offer_acceptance,undefined);assert.equal(feedback.data.payment,undefined);
const metrics=(await call('/api/v1/admin/analytics',{},admin)).data;assert.equal(metrics.requests,1);assert.equal(metrics.qualified,1);assert.equal(metrics.price_interest,1);assert.equal(metrics.offers_accepted,0);assert.equal(metrics.paid,0);assert.equal(metrics.budgets[0].currency,'USD');
await call(path+'/review',post({kind:'test',qualification:'unreviewed'}),admin);
const accepted=await Promise.all([call(path+'/accept-offer',post({offer_id:offer.id,confirm:true}),customer),call(path+'/accept-offer',post({offer_id:offer.id,confirm:true}),customer)]);assert.ok(accepted.every(r=>r.status===200));assert.equal(accepted[0].data.status,'awaiting_payment');
assert.equal((await call(path+'/offer',post(terms),admin)).status,409);
const payments=await Promise.all([call(path+'/payment',post({offer_id:offer.id,amount:'0.01'}),customer),call(path+'/payment',post({offer_id:offer.id}),customer)]);assert.ok(payments.every(r=>r.status===200));const orderId=payments[0].data.payment.order_id;assert.equal(orderId,payments[1].data.payment.order_id);
assert.equal((await call(path+'/confirm-payment',post({order_id:'OTHER',paid:true}),customer)).status,409);
let checked=await call(path+'/confirm-payment',post({order_id:orderId,paid:true}),customer);assert.equal(checked.status,200);assert.equal(checked.data.status,'awaiting_payment');
await control({order_id:orderId,approved:true});const captured=await Promise.all([call(path+'/confirm-payment',post({order_id:orderId}),customer),call(path+'/confirm-payment',post({order_id:orderId}),customer)]);assert.ok(captured.every(r=>r.status===200));assert.equal(captured[0].data.status,'payment_tested');assert.equal(captured[0].data.payment.status,'sandbox_paid');
assert.equal((await call(path+'/decision',post({decision:'completed',response:'no real work'}),admin)).status,409);
const stats=await (await fetch('http://mock:8080/__test/stats')).json();assert.equal(stats.orders,1);assert.equal(stats.captures,1);
const event={id:'TESTEVENT',event_type:'PAYMENT.CAPTURE.COMPLETED',resource:{supplementary_data:{related_ids:{order_id:orderId}}}};
assert.equal((await call('/api/v1/paypal/webhook',post(event))).status,400);
const wh={'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://api.sandbox.paypal.com/v1/notifications/certs/TEST','paypal-transmission-id':'TEST','paypal-transmission-sig':'bad','paypal-transmission-time':new Date().toISOString()};
assert.equal((await call('/api/v1/paypal/webhook',post(event),wh)).status,401);wh['paypal-transmission-sig']='valid-test-signature';assert.equal((await call('/api/v1/paypal/webhook',post(event),wh)).status,200);assert.equal((await call('/api/v1/paypal/webhook',post(event),wh)).status,200);
const mcp=async(name,args)=>call('/mcp',post({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}),{accept:'application/json, text/event-stream'});
let result=await mcp('get_task_status',{id:t.id,access_token:'wrong'});assert.equal(result.data.result.isError,true);
result=await mcp('get_task_status',{id:t.id,access_token:t.access_token});assert.match(result.data.result.content[0].text,/sandbox_paid/);assert.doesNotMatch(result.data.result.content[0].text,/access_hash/);
const rotated=await call(path+'/access',post({}),admin);assert.equal(rotated.status,200);assert.equal((await call(path,{},customer)).status,401);assert.equal((await call(path,{}, {authorization:'Bearer '+rotated.data.access_token})).status,200);
// A provider-side amount mismatch must not advance or capture a different task.
const other=(await call('/api/v1/tasks',post({task:'[TEST] Wrong provider amount',discovery_source:'booking_integration'}))).data;const otherPath='/api/v1/tasks/'+other.id,otherAuth={authorization:'Bearer '+other.access_token};const otherOffer=(await call(otherPath+'/offer',post(terms),admin)).data.offer;await call(otherPath+'/accept-offer',post({offer_id:otherOffer.id,confirm:true}),otherAuth);const otherOrder=(await call(otherPath+'/payment',post({offer_id:otherOffer.id}),otherAuth)).data.payment.order_id;await control({order_id:otherOrder,approved:true,bad_amount:true});assert.equal((await call(otherPath+'/confirm-payment',post({order_id:otherOrder}),otherAuth)).status,502);assert.equal((await call(otherPath,{},otherAuth)).data.status,'awaiting_payment');
console.log('PASS: task privacy, offer identity and concurrency, explicit acceptance, price binding, duplicate payment prevention, approval, verified capture, sandbox isolation, webhook verification/replay, MCP and credential rotation');
const finalMetrics=(await call('/api/v1/admin/analytics',{},admin)).data;assert.equal(finalMetrics.requests,0);assert.equal(finalMetrics.excluded_tests,2);console.log('PASS: internal-review privacy, nonbinding price feedback, English customer access and test-free demand metrics');
