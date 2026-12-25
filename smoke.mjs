import assert from 'node:assert/strict';
const base=process.env.TEST_BASE_URL||'http://127.0.0.1:3000';
const auth={authorization:'Bearer '+process.env.ADMIN_TOKEN};
async function call(path,options={}){const r=await fetch(base+path,options);return {status:r.status,text:await r.text()}}
assert.equal((await call('/health')).status,200);
for(const path of ['/admin','/auftrag','/request','/en','/demo','/llms.txt','/openapi.yaml'])assert.equal((await call(path)).status,200);
assert.equal((await call('/api/v1/admin/tasks')).status,401);
const inbox=await call('/api/v1/admin/tasks',{headers:auth});assert.equal(inbox.status,200);assert.doesNotMatch(inbox.text,/access_hash/);
const tasks=JSON.parse(inbox.text).tasks;
if(tasks.length)assert.equal((await call('/api/v1/tasks/'+tasks[0].id)).status,401);
const list=await call('/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
assert.equal(list.status,200);assert.equal(JSON.parse(list.text).result.tools.length,7);
const payment=JSON.parse((await call('/api/v1/payment-options')).text);assert.equal(payment.crypto_enabled,false);
console.log('PASS: public pages, health, protected admin inbox and task reads, sanitized views, seven MCP tools; payment environment='+payment.environment+', enabled='+payment.enabled);
