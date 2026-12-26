import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { authenticator } from './test-authenticator.mjs';
process.env.NODE_ENV='test';process.env.ADMIN_ORIGIN='http://localhost:3000';process.env.MAIL_SETTINGS_KEY=randomBytes(32).toString('base64');
const {seal,unseal,message}=await import('../src/notifications.js');
test('passkey verification requires the expected origin, challenge and user verification',async()=>{
 const device=authenticator();
 const options=await generateRegistrationOptions({rpName:'Isolated test',rpID:'localhost',userName:'test',authenticatorSelection:{residentKey:'required',userVerification:'required'}});
 const response=device.registration(options);
 const result=await verifyRegistrationResponse({response,expectedChallenge:options.challenge,expectedOrigin:'http://localhost:3000',expectedRPID:'localhost',requireUserVerification:true});assert.equal(result.verified,true);
 await assert.rejects(verifyRegistrationResponse({response,expectedChallenge:options.challenge,expectedOrigin:'https://different.invalid',expectedRPID:'localhost',requireUserVerification:true}));
 const login=await generateAuthenticationOptions({rpID:'localhost',userVerification:'required'});
 const assertion=device.authentication(login);
 const verified=await verifyAuthenticationResponse({response:assertion,expectedChallenge:login.challenge,expectedOrigin:'http://localhost:3000',expectedRPID:'localhost',credential:result.registrationInfo.credential,requireUserVerification:true});assert.equal(verified.verified,true);
 await assert.rejects(verifyAuthenticationResponse({response:device.authentication(login,{verified:false}),expectedChallenge:login.challenge,expectedOrigin:'http://localhost:3000',expectedRPID:'localhost',credential:result.registrationInfo.credential,requireUserVerification:true}));
});
test('mail settings are authenticated-encrypted and alerts contain no task text or access credential',()=>{
 const settings={user:'sender@example.invalid',password:'test-secret-value'};const stored=seal(settings);assert.doesNotMatch(JSON.stringify(stored),/test-secret-value|sender@example/);assert.deepEqual(unseal(stored),settings);
 const invalid={...stored,tag:randomBytes(16).toString('base64')};assert.throws(()=>unseal(invalid));
 const notification=message('12345678-1234-1234-1234-123456789abc');assert.match(notification.text,/http:\/\/localhost:3000\/admin\?task=/);assert.doesNotMatch(notification.text,/access_token|ADMIN_TOKEN|password=/);
});
