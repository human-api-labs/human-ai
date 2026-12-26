import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import nodemailer from 'nodemailer';
import { pool, requireDb, find } from './store.js';
import { authDb, adminOrigin } from './admin-auth.js';
import { fail } from './domain.js';
import { requestKind } from './analytics.js';

const captureMode=process.env.NODE_ENV==='test'&&process.env.MAIL_TEST_MODE==='capture';
const recipient=process.env.NOTIFY_EMAIL_TO||'';
let working=false;
function key() {const value=Buffer.from(process.env.MAIL_SETTINGS_KEY||'','base64');if(value.length!==32)fail(503,'mail_settings_key_missing');return value}
export function seal(value) {
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv);
  const data=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return {iv:iv.toString('base64'),data:data.toString('base64'),tag:cipher.getAuthTag().toString('base64')};
}
export function unseal(value) {
  const decipher=createDecipheriv('aes-256-gcm',key(),Buffer.from(value.iv,'base64'));decipher.setAuthTag(Buffer.from(value.tag,'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.data,'base64')),decipher.final()]).toString('utf8'));
}
async function config() {
  await authDb();const value=(await pool.query("SELECT value FROM human_app_settings WHERE name='gmail_smtp'")).rows[0]?.value;
  return value?unseal(value):null;
}
function transport(value) {
  return nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user:value.user,pass:value.password},tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,disableFileAccess:true,disableUrlAccess:true});
}
export async function save(input) {
  if(!/^[^\s@]+@(?:gmail\.com|googlemail\.com)$/i.test(input.user||''))fail(400,'gmail_address_required');
  const password=String(input.app_password||'').replace(/\s/g,'');
  if(!/^[A-Za-z0-9]{16}$/.test(password))fail(400,'gmail_app_password_required');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient))fail(503,'notification_recipient_missing');
  key();const value={user:input.user.trim(),password};
  if(!captureMode){try{await transport(value).verify()}catch{fail(502,'smtp_connection_failed')}}
  await authDb();await pool.query("INSERT INTO human_app_settings(name,value) VALUES('gmail_smtp',$1) ON CONFLICT(name) DO UPDATE SET value=EXCLUDED.value",[JSON.stringify(seal(value))]);
  await pool.query("UPDATE human_notification_outbox SET next_attempt_at=now(),attempts=0,last_error=NULL WHERE state='pending'");
  return status();
}
export async function status() {
  await requireDb();let saved=null,error=null;
  try{saved=await config()}catch{error='mail_configuration_unavailable'}
  const counts=(await pool.query("SELECT count(*) FILTER(WHERE state='pending') AS pending,count(*) FILTER(WHERE state='sent') AS sent,max(sent_at) AS last_sent FROM human_notification_outbox")).rows[0];
  const lastError=(await pool.query("SELECT last_error FROM human_notification_outbox WHERE last_error IS NOT NULL AND state='pending' ORDER BY next_attempt_at DESC LIMIT 1")).rows[0]?.last_error;
  return {configured:!!saved,recipient,sender:saved?.user||'',pending:Number(counts.pending),sent:Number(counts.sent),last_sent:counts.last_sent,error:error||lastError||null,simulation:captureMode};
}
export function message(taskId, test=false) {
  const link=adminOrigin()+'/admin'+(taskId?'?task='+encodeURIComponent(taskId):'');
  return {subject:test?'HUMAN API · E-Mail-Test':'HUMAN API · Neue Anfrage',text:(test?'Die E-Mail-Verbindung wurde erfolgreich getestet.':'Eine neue Anfrage wartet in deiner geschützten Auftragszentrale.')+'\n\n'+link+'\n\nDiese E-Mail enthält keine Kundentexte oder Zugangsschlüssel. Zum Öffnen ist deine Anmeldung erforderlich.'};
}
async function deliver(value,payload,id) {
  if(captureMode){
    await pool.query('CREATE TABLE IF NOT EXISTS human_mail_test_capture(id text PRIMARY KEY,payload jsonb NOT NULL)');
    await pool.query('INSERT INTO human_mail_test_capture(id,payload) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,JSON.stringify({...payload,to:recipient})]);return;
  }
  await transport(value).sendMail({from:{name:'HUMAN API',address:value.user},to:recipient,...payload,messageId:`<human-api-${id}@${new URL(adminOrigin()).hostname}>`,disableFileAccess:true,disableUrlAccess:true});
}
export async function sendTest() {
  const value=await config();if(!value)fail(409,'mail_not_configured');
  try{await deliver(value,message(null,true),'test-'+randomBytes(12).toString('hex'))}catch{fail(502,'smtp_send_failed')}
  return {sent:true,simulation:captureMode};
}
export async function pump() {
  if(working)return;working=true;
  try{
    const value=await config();if(!value||!recipient)return;
    const recent=Number((await pool.query("SELECT count(*) FROM human_notification_outbox WHERE sent_at>now()-interval '1 hour'")).rows[0].count);
    if(recent>=12)return;
    const row=(await pool.query(`WITH candidate AS (SELECT id FROM human_notification_outbox WHERE state='pending' AND next_attempt_at<=now() AND (lease_until IS NULL OR lease_until<now()) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1)
      UPDATE human_notification_outbox AS item SET lease_until=now()+interval '2 minutes' FROM candidate WHERE item.id=candidate.id RETURNING item.*`)).rows[0];
    if(!row)return;
    try{
      const task=await find(row.task_id);
      if(!task||requestKind(task)!=='real'){await pool.query("UPDATE human_notification_outbox SET state='skipped',lease_until=NULL WHERE id=$1",[row.id]);return}
      await deliver(value,message(task.id),row.id);
      await pool.query("UPDATE human_notification_outbox SET state='sent',sent_at=now(),lease_until=NULL,last_error=NULL WHERE id=$1",[row.id]);
    }catch(error){
      const code=['EAUTH','ETIMEDOUT','ECONNECTION','ESOCKET'].includes(error.code)?error.code:'mail_send_failed';
      const delay=Math.min(3600,60*2**Math.min(row.attempts,6));
      await pool.query("UPDATE human_notification_outbox SET attempts=attempts+1,next_attempt_at=now()+$2*interval '1 second',lease_until=NULL,last_error=$3 WHERE id=$1",[row.id,delay,code]);
    }
  }finally{working=false}
}
export function start() {const timer=setInterval(()=>pump().catch(()=>console.error('notification_worker_unavailable')),15000);timer.unref();}
