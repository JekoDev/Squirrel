import {test} from 'node:test';
import assert from 'node:assert/strict';
import {csvHeader, previewEmployees} from '../apps/web/src/employee-import.ts';

const sites = [{code:'A',id:'a'},{code:'B',id:'b'}];
const preview = text => previewEmployees(csvHeader+'\n'+text,[{username:'ROOT'}],sites);

test('CSV preserves quoted names, line numbers and distinct warehouse grants',()=>{
  const [row] = previewEmployees('\uFEFF'+csvHeader.replaceAll(',',';')+'\r\n\r\nHazel;"Blatt, ""Grün""";operator;A:view|B:edit',[],sites);
  assert.deepEqual(row,{line:3,username:'hazel',displayName:'Blatt, "Grün"',role:'operator',access:'A:view|B:edit',
    warehouseGrants:[{warehouseId:'a',accessLevel:'view'},{warehouseId:'b',accessLevel:'edit'}],errors:[]});
});

test('CSV catches duplicates on both lines, invalid roles, malformed data and ambiguous grants',()=>{
  assert.deepEqual(preview('root,One,operator,A:view\nROOT,Two,viewer,B:edit').map(r=>r.errors),
    [['existing','duplicate'],['existing','access','duplicate']]);
  for(const access of ['A:view|A:edit','X:view','A:write','A:view:edit','B:edit|']) {
    assert.deepEqual(preview('new,Name,operator,'+access)[0].errors,['access']);
  }
  assert.deepEqual(preview('new,Name,admin,A:view')[0].errors,['access']);
  assert.deepEqual(preview('new,Name,admin,')[0].errors,[]);
  assert.deepEqual(preview('?, ,boss,')[0].errors,['username','name','role']);
  for(const bad of ['new,"broken,viewer,','new,Name,viewer,A:view,extra','new,Name,viewer']) {
    assert.deepEqual(preview(bad)[0].errors,['columns']);
  }
});

test('CSV refuses password columns and empty or oversized batches',()=>{
  assert.throws(()=>previewEmployees(csvHeader+',password\nnew,Name,viewer,,secret',[],sites),/header/);
  assert.throws(()=>preview(''),/size/);
  const rows=Array.from({length:100},(_,i)=>'user'+i+',Name,viewer,').join('\n');
  assert.equal(preview(rows).length,100);
  assert.throws(()=>preview(rows+'\nextra,Name,viewer,'),/size/);
});
