import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { totpCode, base32, sealTotp, openTotp, matchTotp } from '../apps/api/src/totp.ts';

test('authenticator matches the six trailing digits of RFC 6238 SHA-1 vectors and refuses reuse', () => {
  const seed = Buffer.from('12345678901234567890');
  assert.equal(base32(seed),'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for(const [seconds,expected] of [[59,'287082'],[1111111109,'081804'],[1234567890,'005924'],[2000000000,'279037']]) {
    const step = Math.floor(seconds/30);
    assert.equal(totpCode(seed,step),expected);
    assert.equal(matchTotp(seed,expected,-1,seconds*1000),step);
    assert.equal(matchTotp(seed,expected,step,seconds*1000),null);
    assert.equal(matchTotp(seed,expected,-1,seconds*1000+60000),null);
  }
});

test('enrollment proof cannot be reused as stored secret or outside account, session or validity', t => {
  t.mock.timers.enable({apis:['Date'],now:1000000});
  const subject = {tenantId:'a',id:'user'};
  const key = randomBytes(32), secret = randomBytes(20);
  const proof=sealTotp(key,secret,subject,'one');
  assert.deepEqual(openTotp(key,proof,subject,'one'),secret);
  assert.throws(()=>openTotp(key,proof,subject));
  assert.throws(()=>openTotp(key,proof,subject,'two'));
  assert.throws(()=>openTotp(key,proof,{...subject,tenantId:'b'},'one'));
  assert.throws(()=>openTotp(key,proof,{...subject,id:'other'},'one'));
  assert.throws(()=>openTotp(null,proof,subject,'one'));
  t.mock.timers.tick(300001);
  assert.throws(()=>openTotp(key,proof,subject,'one'));
});
