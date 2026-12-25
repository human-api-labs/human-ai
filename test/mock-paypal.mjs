import http from 'node:http';
const orders = new Map(), ids = new Map(); let counter = 0, captures = 0;
const json = (res, code, data) => { res.writeHead(code, {'content-type':'application/json'}); res.end(JSON.stringify(data)); };
http.createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);const raw=Buffer.concat(chunks).toString();
  let body={};try{body=raw?JSON.parse(raw):{}}catch{}
  if(req.url==='/v1/oauth2/token')return json(res,200,{access_token:'mock-only',expires_in:3600});
  if(req.url==='/v1/notifications/verify-webhook-signature')return json(res,200,{verification_status:body.transmission_sig==='valid-test-signature'?'SUCCESS':'FAILURE'});
  if(req.url==='/__test/stats')return json(res,200,{orders:orders.size,captures});
  if(req.url==='/__test/control'){
    const order=orders.get(body.order_id);if(!order)return json(res,404,{});
    if(body.approved)order.status='APPROVED';
    if(body.bad_amount)order.purchase_units[0].amount.value='0.01';
    if(body.capture_status&&order.purchase_units[0].payments)order.purchase_units[0].payments.captures[0].status=body.capture_status;
    return json(res,200,{});
  }
  if(req.method==='POST'&&req.url==='/v2/checkout/orders'){
    const requestId=req.headers['paypal-request-id'];
    if(ids.has(requestId))return json(res,200,orders.get(ids.get(requestId)));
    const id='TESTORDER'+(++counter);const order={...body,id,status:'CREATED',links:[{rel:'payer-action',href:'https://www.sandbox.paypal.com/checkoutnow?token='+id}]};
    orders.set(id,order);ids.set(requestId,id);return json(res,201,order);
  }
  const orderMatch=req.url.match(/^\/v2\/checkout\/orders\/(TESTORDER\d+)(\/capture)?$/);
  if(orderMatch){const order=orders.get(orderMatch[1]);if(!order)return json(res,404,{});
    if(orderMatch[2]&&req.method==='POST'){
      if(order.status==='APPROVED'){captures++;order.status='COMPLETED';order.purchase_units[0].payments={captures:[{id:'CAPTURE'+order.id,status:'COMPLETED',amount:{...order.purchase_units[0].amount},supplementary_data:{related_ids:{order_id:order.id}}}]}}
      else if(order.status!=='COMPLETED')return json(res,422,{error:'not_approved'});
    }return json(res,200,order);
  }
  const captureMatch=req.url.match(/^\/v2\/payments\/captures\/CAPTURE(TESTORDER\d+)$/);
  if(captureMatch){const c=orders.get(captureMatch[1])?.purchase_units[0].payments?.captures[0];return json(res,c?200:404,c||{})}
  json(res,404,{});
}).listen(8080);
