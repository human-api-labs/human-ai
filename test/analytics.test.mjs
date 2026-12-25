import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, requestKind } from '../src/analytics.js';
import { view } from '../src/domain.js';
test('demand excludes tests and spam, keeps currencies separate and does not invent sales',()=>{
 const tasks=[
  {task:'[TEST] fake demand',offer:{id:'test',amount_minor:500000,currency:'USD'},payment:{status:'paid',environment:'live'}},
  {task:'Spam',operator_review:{kind:'spam'}},
  {task:'Photo request',created_at:new Date().toISOString(),discovery_source:'linkedin',budget:{amount:5000,currency:'USD'},offer:{id:'one',amount_minor:400000,currency:'USD'},operator_review:{kind:'real',qualification:'qualified',note:'private'},customer_feedback:{assessment:'price_acceptable',offer_id:'one'}},
  {task:'Inspection',discovery_source:'linkedin',budget:{amount:300,currency:'EUR'},offer:{id:'two',amount_minor:20000,currency:'EUR'},customer_feedback:{assessment:'price_acceptable',offer_id:'old'},payment:{status:'sandbox_paid',environment:'sandbox'}}
 ];
 const result=summarize(tasks);assert.equal(result.requests,2);assert.equal(result.excluded_tests,1);assert.equal(result.excluded_spam,1);assert.equal(result.qualified,1);assert.equal(result.offered,2);assert.equal(result.price_interest,1);assert.equal(result.paid,0);assert.equal(result.requests_last_30_days,1);assert.equal(result.budgets.length,2);assert.deepEqual(result.sources,[{source:'linkedin',count:2}]);assert.doesNotMatch(JSON.stringify(result),/private|Photo request/);
 assert.equal(requestKind({task:'[TEST] formerly test',operator_review:{kind:'real'}}),'real');
});
test('internal demand review and notes never reach requester views',()=>{
 const task={id:'task',access_hash:'hash',operator_review:{kind:'real',qualification:'qualified',note:'INTERNAL ONLY'}};
 assert.equal(view(task).operator_review,undefined);assert.equal(view(task).access_hash,undefined);assert.equal(view(task,{admin:true}).operator_review.note,'INTERNAL ONLY');assert.equal(view(task,{admin:true}).access_hash,undefined);
});
