import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { pool, requireDb } from './store.js';
import { fail, tokenHash } from './domain.js';

const origin = process.env.ADMIN_ORIGIN || '';
const testing = process.env.NODE_ENV === 'test';
const url = origin ? new URL(origin) : null;
const enabled = !!url && !isIP(url.hostname) && (url.protocol === 'https:' || (testing && url.hostname === 'localhost'));
const sessionName = '__Host-human_admin', challengeName = '__Host-human_challenge';
const random = () => randomBytes(32).toString('base64url');
const equal = (a, b) => { const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y); };
let ready;
export async function authDb() {
  if (!ready) ready = (async () => {
    await requireDb();
    await pool.query(`CREATE TABLE IF NOT EXISTS human_app_settings(name text PRIMARY KEY,value jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS human_admin_passkeys(id text PRIMARY KEY,public_key bytea NOT NULL,counter bigint NOT NULL,transports jsonb NOT NULL DEFAULT '[]',name text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),last_used_at timestamptz);
      CREATE TABLE IF NOT EXISTS human_admin_sessions(hash text PRIMARY KEY,csrf text NOT NULL,kind text NOT NULL,verified_at timestamptz,expires_at timestamptz NOT NULL);
      CREATE TABLE IF NOT EXISTS human_admin_challenges(hash text PRIMARY KEY,payload jsonb NOT NULL,expires_at timestamptz NOT NULL);`);
    await pool.query("INSERT INTO human_app_settings(name,value) VALUES('owner_handle',$1) ON CONFLICT DO NOTHING",[JSON.stringify(random())]);
  })();
  await ready;
}
function cookie(req, name) {
  const found=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
  const value=found?.slice(name.length+1)||'';return /^[A-Za-z0-9_-]{20,100}$/.test(value)?value:'';
}
function setCookie(res,name,value,seconds) {
  const previous=res.getHeader('set-cookie')||[];
  const item=`${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
  res.setHeader('set-cookie',[...(Array.isArray(previous)?previous:[previous]),item]);
}
export function requireOrigin(req) {
  if (!enabled || req.headers.origin !== origin) fail(403,'admin_origin_required');
}
export async function session(req) {
  await authDb();
  if (!enabled || (!testing && req.headers.host !== url.host)) return null;
  const value=cookie(req,sessionName);if(!value)return null;
  const record=(await pool.query('SELECT * FROM human_admin_sessions WHERE hash=$1 AND expires_at>now()',[tokenHash(value)])).rows[0];
  return record?{...record,source:'session'}:null;
}
export async function authorize(req, { recent = false } = {}) {
  // The old random administrator token is retained for private recovery/CLI use.
  const supplied=String(req.headers.authorization||'');
  if (!recent && process.env.ADMIN_TOKEN && equal(supplied,'Bearer '+process.env.ADMIN_TOKEN)) {
    if(req.headers.origin&&req.headers.origin!==origin)fail(403,'admin_origin_required');
    return {source:'recovery_token'};
  }
  const auth=await session(req);if(!auth)fail(401,'admin_authorization_required');
  if(!['GET','HEAD'].includes(req.method)) {
    requireOrigin(req);
    if(!equal(String(req.headers['x-csrf-token']||''),auth.csrf))fail(403,'csrf_required');
  }
  if(recent&&(!auth.verified_at||Date.parse(auth.verified_at)<Date.now()-15*60000))fail(403,'recent_passkey_required');
  return auth;
}
async function newSession(res, kind, verified = false) {
  const value=random(),csrf=random(),seconds=kind==='bootstrap'?600:30*86400;
  await pool.query('INSERT INTO human_admin_sessions(hash,csrf,kind,verified_at,expires_at) VALUES($1,$2,$3,$4,now()+$5*interval \'1 second\')',[tokenHash(value),csrf,kind,verified?new Date():null,seconds]);
  setCookie(res,sessionName,value,seconds);return {authenticated:true,csrf,verified,expires_in:seconds};
}
export async function bootstrap(req,res) {
  requireOrigin(req);
  if(!process.env.ADMIN_TOKEN||!equal(String(req.headers.authorization||''),'Bearer '+process.env.ADMIN_TOKEN))fail(401,'admin_authorization_required');
  await authDb();return newSession(res,'bootstrap');
}
export async function status(req) {
  await authDb();const auth=await session(req);
  const count=Number((await pool.query('SELECT count(*) FROM human_admin_passkeys')).rows[0].count);
  return {enabled,admin_origin:origin,has_passkey:count>0,authenticated:!!auth,csrf:auth?.csrf,verified:!!auth?.verified_at,requires_setup:count===0};
}
async function ownerHandle() { return (await pool.query("SELECT value FROM human_app_settings WHERE name='owner_handle'")).rows[0].value; }
async function challenge(res,payload) {
  const id=random();await pool.query('INSERT INTO human_admin_challenges(hash,payload,expires_at) VALUES($1,$2,now()+interval \'5 minutes\')',[tokenHash(id),JSON.stringify(payload)]);
  setCookie(res,challengeName,id,300);
}
async function consume(req,res,type) {
  const id=cookie(req,challengeName);if(!id)fail(400,'challenge_missing');
  const entry=(await pool.query('DELETE FROM human_admin_challenges WHERE hash=$1 RETURNING payload,expires_at',[tokenHash(id)])).rows[0];
  setCookie(res,challengeName,'',0);
  if(!entry||Date.parse(entry.expires_at)<Date.now()||entry.payload.type!==type)fail(400,'challenge_expired_or_used');
  return entry.payload;
}
export async function registrationOptions(req,res) {
  requireOrigin(req);const auth=await authorize(req);
  if(auth.source!=='session'||(auth.kind!=='bootstrap'&&(!auth.verified_at||Date.parse(auth.verified_at)<Date.now()-15*60000)))fail(403,'recent_passkey_required');
  const credentials=(await pool.query('SELECT id,transports FROM human_admin_passkeys')).rows;
  if(credentials.length>=10)fail(409,'passkey_limit');
  const options=await generateRegistrationOptions({rpName:'HUMAN API',rpID:url.hostname,userName:'HUMAN API owner',userDisplayName:'HUMAN API Verwaltung',userID:Buffer.from(await ownerHandle(),'base64url'),attestationType:'none',authenticatorSelection:{residentKey:'required',userVerification:'required'},excludeCredentials:credentials,timeout:120000});
  await challenge(res,{type:'registration',challenge:options.challenge,session_hash:auth.hash});return options;
}
export async function register(req,res,input) {
  requireOrigin(req);const auth=await authorize(req);
  if(auth.source!=='session')fail(403,'session_required');
  const pending=await consume(req,res,'registration');if(pending.session_hash!==auth.hash)fail(403,'challenge_session_mismatch');
  let result;try{result=await verifyRegistrationResponse({response:input.response,expectedChallenge:pending.challenge,expectedOrigin:origin,expectedRPID:url.hostname,requireUserVerification:true})}catch{fail(400,'passkey_verification_failed')}
  if(!result.verified||!result.registrationInfo.userVerified)fail(400,'passkey_verification_failed');
  const credential=result.registrationInfo.credential;
  const name=typeof input.name==='string'?input.name.trim().slice(0,80):'Mein Passkey';
  await pool.query('INSERT INTO human_admin_passkeys(id,public_key,counter,transports,name) VALUES($1,$2,$3,$4,$5)',[credential.id,Buffer.from(credential.publicKey),credential.counter,JSON.stringify(input.response.response.transports||[]),name||'Mein Passkey']);
  await pool.query('DELETE FROM human_admin_sessions WHERE hash=$1',[auth.hash]);
  return newSession(res,'passkey',true);
}
export async function loginOptions(req,res) {
  requireOrigin(req);await authDb();
  if(!Number((await pool.query('SELECT count(*) FROM human_admin_passkeys')).rows[0].count))fail(409,'no_passkey_registered');
  const options=await generateAuthenticationOptions({rpID:url.hostname,userVerification:'required',timeout:120000});
  await challenge(res,{type:'authentication',challenge:options.challenge});return options;
}
export async function login(req,res,input) {
  requireOrigin(req);await authDb();const pending=await consume(req,res,'authentication');
  const credentialId=input.response?.id;if(typeof credentialId!=='string')fail(400,'invalid_passkey_response');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const saved=(await client.query('SELECT * FROM human_admin_passkeys WHERE id=$1 FOR UPDATE',[credentialId])).rows[0];if(!saved)fail(401,'passkey_not_registered');
    const handle=input.response.response?.userHandle;if(handle&&handle!==await ownerHandle())fail(401,'passkey_user_mismatch');
    let result;try{result=await verifyAuthenticationResponse({response:input.response,expectedChallenge:pending.challenge,expectedOrigin:origin,expectedRPID:url.hostname,credential:{id:saved.id,publicKey:new Uint8Array(saved.public_key),counter:Number(saved.counter),transports:saved.transports},requireUserVerification:true})}catch{fail(401,'passkey_verification_failed')}
    if(!result.verified||!result.authenticationInfo.userVerified)fail(401,'passkey_verification_failed');
    await client.query('UPDATE human_admin_passkeys SET counter=$2,last_used_at=now() WHERE id=$1',[saved.id,result.authenticationInfo.newCounter]);await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  const old=await session(req);if(old)await pool.query('DELETE FROM human_admin_sessions WHERE hash=$1',[old.hash]);
  return newSession(res,'passkey',true);
}
export async function logout(req,res) {
  requireOrigin(req);const auth=await authorize(req);if(auth.source==='session')await pool.query('DELETE FROM human_admin_sessions WHERE hash=$1',[auth.hash]);
  setCookie(res,sessionName,'',0);return {authenticated:false};
}
export async function cleanup() { await authDb();await pool.query('DELETE FROM human_admin_sessions WHERE expires_at<now();DELETE FROM human_admin_challenges WHERE expires_at<now()'); }
export const adminOrigin=()=>origin;
