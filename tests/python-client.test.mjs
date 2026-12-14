import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPythonClient} from './helpers/python-client.mjs';
import {authenticatorCode} from './helpers/authenticator.mjs';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildServer} from '../apps/api/src/server.ts';

test('Python client authenticates and posts a receipt once against a real API', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'squirrel-python-'));
  const server=buildServer({dbPath:join(dir,'fixture.sqlite'),logger:false,secureCookies:false,mfaPolicy:'optional',totpKeyHex:randomBytes(32).toString('hex')});
  t.after(async()=>{
    await server.close();
    await rm(dir,{recursive:true,force:true});
  });
  const password=randomUUID()+'xA1';
  const bootstrap=await server.inject({method:'POST',url:'/api/v1/auth/bootstrap',
    payload:{username:'pyadmin',displayName:'Fixture Admin',password}});
  assert.equal(bootstrap.statusCode,201);
  const origin=await server.listen({host:'127.0.0.1',port:0});
  await checkPythonClient(origin,{password});
  const headers={cookie:bootstrap.headers['set-cookie'].split(';')[0],'x-csrf-token':bootstrap.json().csrfToken};
  const action=body=>server.inject({method:'POST',url:'/api/v1/auth/authenticator',headers,payload:{currentPassword:password,...body}});
  const setup=await action({action:'begin'});
  assert.equal(setup.statusCode,200);
  const {secret,proof}=setup.json();
  assert.equal((await action({action:'enable',proof,otp:authenticatorCode(secret)})).statusCode,200);
  await checkPythonClient(origin,{password,otp:authenticatorCode(secret,1)});
});
