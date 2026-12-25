import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { makeOffer, requireOffer, newAccess, checkAccess, view, validateOrder, applyCapture } from '../src/domain.js';
const sample={scope:'Photograph a house from public land',amount:'5000.00',currency:'USD',expires_at:new Date(Date.now()+86400000).toISOString(),delivery:'On the agreed date',terms:'Total including agreed travel and third-party costs.',costs_included:true};
test('money, expiry and immutable offer identity',()=>{
 const o=makeOffer(sample);assert.equal(o.amount_minor,500000);assert.throws(()=>makeOffer({...sample,amount:'0.00'}));assert.throws(()=>makeOffer({...sample,amount:'5.001'}));assert.throws(()=>makeOffer({...sample,expires_at:'2020-01-01T00:00:00Z'}));assert.throws(()=>requireOffer({offer:o},'other'));
});
test('task credentials are separate, hashed, and never included in public view',()=>{
 const a=newAccess(),b=newAccess(),task={id:'id',access_hash:a.hash};checkAccess(task,a.token);assert.throws(()=>checkAccess(task,b.token));assert.throws(()=>checkAccess(task,'id'));assert.equal(view(task).access_hash,undefined);
});
test('capture binds amount, currency and offer; sandbox cannot release real work',()=>{
 const offer=makeOffer(sample),task={id:'task',offer,status:'awaiting_payment',payment:{order_id:'ORDER'}};
 const unit={custom_id:'task:'+offer.id,invoice_id:offer.id,amount:{value:'5000.00',currency_code:'USD'}};validateOrder(task,{purchase_units:[unit]});assert.throws(()=>validateOrder(task,{purchase_units:[{...unit,amount:{value:'1.00',currency_code:'USD'}}]}));
 const capture={id:'CAPTURE',status:'COMPLETED',amount:unit.amount};applyCapture(task,capture,'sandbox');assert.equal(task.status,'payment_tested');assert.equal(task.payment.status,'sandbox_paid');
 const real={...task,status:'awaiting_payment',payment:{}};applyCapture(real,capture,'live');assert.equal(real.status,'accepted');assert.equal(real.payment.status,'paid');applyCapture(real,{...capture,status:'REFUNDED'},'live');assert.equal(real.status,'payment_review');
 assert.throws(()=>applyCapture(real,{...capture,amount:{value:'4999.00',currency_code:'USD'}},'live'));
});
test('live payments require an explicit enable flag; disabled mode cannot create an order',()=>{
 const moduleUrl=new URL('../src/paypal.js',import.meta.url).href;
 const script=`const p=await import(${JSON.stringify(moduleUrl)});if(p.paymentConfig().enabled)process.exit(2);try{await p.createOrder({});process.exit(3)}catch(e){if(e.message!=='paypal_not_configured')process.exit(4)}`;
 for(const mode of ['disabled','live']){const result=spawnSync(process.execPath,['--input-type=module','-e',script],{env:{...process.env,PAYPAL_MODE:mode,PAYPAL_LIVE_ENABLED:'false',PAYPAL_CLIENT_ID:'test',PAYPAL_CLIENT_SECRET:'test',PAYPAL_WEBHOOK_ID:'test',NODE_ENV:'production',PAYPAL_TEST_API_URL:'http://not-used.invalid'}});assert.equal(result.status,0,result.stderr.toString())}
});
