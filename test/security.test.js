import test from 'node:test';
import assert from 'node:assert/strict';
import { passwordHash,passwordMatches,canPublish,canSubscribe,signature,verifySignature } from '../src/security.js';
import { productionProblems } from '../src/config.js';
test('Secrets worden gezouten gehasht, onjuist wachtwoord geweigerd',async()=>{
  const a=await passwordHash('sterk-wachtwoord'),b=await passwordHash('sterk-wachtwoord');
  assert.notEqual(a,b);assert.ok(await passwordMatches('sterk-wachtwoord',a));assert.equal(await passwordMatches('verkeerd',a),false);
});
test('Topic-ACLs sluiten andere devices, wildcards en retained events uit',()=>{
  const id='slip-aabbccddeeff';
  for(const t of ['status','state','event'])assert.ok(canPublish(id,`slip/v1/${id}/${t}`));
  assert.equal(canPublish(id,`slip/v1/${id}/cmd`),false);
  assert.equal(canPublish(id,'slip/v1/slip-112233445566/event'),false);
  assert.equal(canPublish(id,`slip/v1/${id}/event`,true),false);
  assert.ok(canSubscribe(id,`slip/v1/${id}/cmd`));
  assert.equal(canSubscribe(id,'slip/v1/+/cmd'),false);
  assert.equal(canSubscribe(id,'#'),false);
});
test('Downloadhandtekening bindt bestand en vervaltijd',()=>{
  const time=Date.now(),expires=time+1800000,s=signature('secret','file',expires);
  assert.ok(verifySignature('secret','file',expires,s,time));
  assert.equal(verifySignature('secret','other',expires,s,time),false);
  assert.equal(verifySignature('secret','file',expires,s,expires+1),false);
  assert.equal(verifySignature('secret','file',expires,'x',time),false);
});
test('Productieconfiguratie weigert plaintext en onbewezen TLS',()=>{
  const c={publicUrl:'http://example.test',mqttUrl:'mqtt://example.test',enableSimulator:true,allowEnrollment:true,enrollmentAllowlist:[],gates:{embeddedCa:false}};
  const errors=productionProblems(c);assert.ok(errors.length>=5);assert.ok(errors.some(e=>e.includes('PUBLIC_URL')));assert.ok(errors.some(e=>e.includes('Simulator')));
});
