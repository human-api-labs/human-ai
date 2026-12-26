// Software authenticator fixtures for the isolated localhost test database only.
import { randomBytes, generateKeyPairSync, createHash, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
const b64=data=>Buffer.from(data).toString('base64url');
const hash=data=>createHash('sha256').update(data).digest();
export function authenticator() {
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=publicKey.export({format:'jwk'}),id=randomBytes(32);let counter=0,userHandle;
  const key=isoCBOR.encode(new Map([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x,'base64url')],[-3,Buffer.from(jwk.y,'base64url')]]));
  return {
    registration(options,{origin='http://localhost:3000'}={}) {
      userHandle=options.user.id;
      const clientData=Buffer.from(JSON.stringify({type:'webauthn.create',challenge:options.challenge,origin,crossOrigin:false}));
      const length=Buffer.alloc(2);length.writeUInt16BE(id.length);
      const authData=Buffer.concat([hash(options.rp.id),Buffer.from([0x45]),Buffer.alloc(4),Buffer.alloc(16),length,id,key]);
      const attestation=isoCBOR.encode(new Map([['fmt','none'],['attStmt',new Map()],['authData',authData]]));
      return {id:b64(id),rawId:b64(id),type:'public-key',authenticatorAttachment:'platform',clientExtensionResults:{credProps:{rk:true}},response:{clientDataJSON:b64(clientData),attestationObject:b64(attestation),transports:['internal']}};
    },
    authentication(options,{origin='http://localhost:3000',verified=true}={}) {
      const clientData=Buffer.from(JSON.stringify({type:'webauthn.get',challenge:options.challenge,origin,crossOrigin:false}));
      const count=Buffer.alloc(4);count.writeUInt32BE(++counter);
      const authData=Buffer.concat([hash(options.rpId),Buffer.from([verified?0x05:0x01]),count]);
      const signature=sign('sha256',Buffer.concat([authData,hash(clientData)]),privateKey);
      return {id:b64(id),rawId:b64(id),type:'public-key',authenticatorAttachment:'platform',clientExtensionResults:{},response:{clientDataJSON:b64(clientData),authenticatorData:b64(authData),signature:b64(signature),userHandle}};
    }
  };
}
