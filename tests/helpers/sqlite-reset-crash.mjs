import {DatabaseSync} from 'node:sqlite';
import {readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import assert from 'node:assert/strict';
import {commitWorkspace} from '../../scripts/workspace-maintenance-service.mjs';

// Only test fixtures can inject a process exit. Never expose a crash switch
// through the maintenance protocol or production environment.
const {dir,phase,message}=JSON.parse(readFileSync(0,'utf8'));
assert.equal(dirname(realpathSync(dir)),realpathSync(tmpdir()));
assert.match(basename(dir),/^squirrel-maint-[a-zA-Z0-9]+$/);
assert.ok(['before','after'].includes(phase));
const file=join(dir,'fixture.sqlite');
assert.equal(dirname(realpathSync(file)),realpathSync(dir));
const db=new DatabaseSync(file);
db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF');
const run=db.exec.bind(db);
db.exec=sql=>{
  if(sql!=='COMMIT') return run(sql);
  if(phase==='before') process.exit(71);
  run(sql);
  process.exit(72);
};
await commitWorkspace({db,dir,codeDir:join(dir,'private')},message);
throw Error('Missing transaction boundary');
