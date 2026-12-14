import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';

// Release artwork only uses PNG with standard colour/size chunks and baseline
// JPEG. Require review of any other metadata or trailing payload.
function checkPng(data){
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const chunks=[];
  let offset=8;
  while(offset<data.length){
    const type=data.toString('ascii',offset+4,offset+8);
    assert.ok(['IHDR','IDAT','sRGB','gAMA','pHYs','IEND'].includes(type),'Unexpected PNG metadata');
    chunks.push(type);
    const length=data.readUInt32BE(offset);
    offset+=length+12;
    if(type==='IEND'){
      assert.equal(length,0);
      break;
    }
  }
  assert.equal(chunks[0],'IHDR');
  assert.ok(chunks.includes('IDAT'));
  assert.equal(chunks.at(-1),'IEND');
  assert.equal(offset,data.length);
}
function checkJpeg(data){
  assert.equal(data.readUInt16BE(0),0xffd8);
  let offset=2;
  while(offset<data.length){
    const marker=data.readUInt16BE(offset);
    assert.ok([0xffe0,0xffe2,0xffdb,0xffc0,0xffc4,0xffda].includes(marker),'Unexpected JPEG metadata');
    const size=data.readUInt16BE(offset+2);
    assert.ok(size>=2);
    if(marker===0xffe2){
      // Only the reviewed Chrome RGB colour profile from the two preview cards.
      assert.equal(createHash('sha256').update(data.subarray(offset+4,offset+size+2)).digest('hex'),
        'c3bb12de30d7357252ec3a5ec781bd2f8a6dd8c69dd7d3de97bbac262d9e1fd4');
    }
    if(marker===0xffe0){
      assert.equal(size,16);
      assert.equal(data.toString('ascii',offset+4,offset+9),'JFIF\0');
    }
    offset+=2+size;
    if(marker===0xffda){
      while(offset<data.length-1){
        if(data[offset++]!==255) continue;
        const code=data[offset++];
        if(code===0 || (code>=208 && code<=215)) continue;
        assert.equal(code,217,'Unexpected marker after scan');
        assert.equal(offset,data.length);
        return;
      }
    }
  }
  assert.fail('Missing JPEG end marker');
}
test('release screenshots and logos contain no unreviewed metadata chunks or trailing bytes',async()=>{
  for(const path of ['apps/landing','apps/web/public','screenshots','docs/screenshots']){
    const dir=new URL('../'+path+'/',import.meta.url);
    const files=(await readdir(dir)).filter(name=>/\.(png|jpe?g)$/i.test(name));
    assert.ok(files.length>0);
    for(const name of files){
      const data=await readFile(new URL(name,dir));
      try{ (/\.png$/i.test(name)?checkPng:checkJpeg)(data); }
      catch(error){ throw new Error('Review release image '+path+'/'+name,{cause:error}); }
    }
  }
});
test('image checks refuse hidden metadata and appended data',async()=>{
  const dir=new URL('../apps/landing/',import.meta.url);
  for(const [suffix,check] of [['png',checkPng],['jpg',checkJpeg]]){
    const bytes=await readFile(new URL('squirrel-en.'+suffix,dir));
    assert.throws(()=>check(Buffer.concat([bytes,Buffer.from('extra')])));
    assert.throws(()=>check(bytes.subarray(0,-1)));
    if(suffix==='png') bytes.write('tEXt',12);
    else bytes.writeUInt16BE(0xffe1,2);
    assert.throws(()=>check(bytes));
  }
});
