import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,linkSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {readPrivateFile,readProjectFile} from '../scripts/read-private-file.mjs';

test('private reads require a bounded regular file with owner-only access on Unix', t=>{
  const dir=mkdtempSync(join(tmpdir(),'squirrel-private-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture');
  writeFileSync(path,'test',{mode:0o600});
  assert.equal(readPrivateFile(path,4,'invalid'),'test');
  assert.equal(readProjectFile(path,3,'invalid'),null);
  const alias=join(dir,'alias');
  linkSync(path,alias);
  assert.throws(()=>readPrivateFile(path,4,'invalid'),/invalid/);
  assert.throws(()=>readPrivateFile(alias,4,'invalid'),/invalid/);
  rmSync(alias);
  assert.throws(()=>readPrivateFile(path,3,'invalid'),/invalid/);
  assert.throws(()=>readPrivateFile(dir,4,'invalid'),/invalid/);
  if(process.platform!=='win32'){
    const link=join(dir,'link');
    symlinkSync(path,link);
    assert.throws(()=>readPrivateFile(link,4,'invalid'),/invalid/);
    chmodSync(path,0o644);
    assert.throws(()=>readPrivateFile(path,4,'invalid'),/invalid/);
  }
});
