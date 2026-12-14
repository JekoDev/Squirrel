#!/usr/bin/env node
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {decodeText,isSensitiveFileName,scanText} from './security-preflight.mjs';

const run=promisify(execFile);
const limit=2_000_000;
async function git(root,args,maxBuffer=8*1024*1024) {
  try {
    return (await run('git',['--no-replace-objects',...args],{cwd:root,windowsHide:true,
      env:{...process.env,GIT_NO_LAZY_FETCH:'1'},encoding:'buffer',maxBuffer})).stdout;
  } catch {
    throw new Error('Git index could not be read completely.');
  }
}

export async function scanIndex(root) {
  const snapshot=()=>git(root,['ls-files','--stage','--full-name','-z', ':/']);
  const before=await snapshot();
  const records=new TextDecoder('utf-8',{fatal:true}).decode(before).split('\0').filter(Boolean);
  if (!records.length) throw new Error('Git index is empty. No staged snapshot to inspect.');
  const result={entries:records.length,scanned:0,binary:0,oversized:0,findings:[]};
  const cache=new Map();
  for (const record of records) {
    const match=/^([0-7]{6}) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])\t([\s\S]+)$/.exec(record);
    if (!match || match[3]!=='0') throw new Error('Malformed or unmerged Git index. Resolve conflicts before release.');
    const [,mode,id,,file]=match;
    const flag=reason=>result.findings.push({file,kind:'artifact',line:null,reason});
    if (isSensitiveFileName(path.posix.basename(file)) || /(?:^|\/)\.squirrel(?:\/|$)/i.test(file))
      flag('sensitive path in Git index');
    if (!['100644','100755'].includes(mode)) {
      flag('non-regular index entry requires separate review');
      continue;
    }
    // Scan the staged blob, never a worktree path or a symlink target.
    if (!cache.has(id)) {
      const size=Number((await git(root,['cat-file','-s',id])).toString().trim());
      if (!Number.isSafeInteger(size) || size<0) throw new Error('Invalid staged blob metadata.');
      if (size>limit) {
        result.oversized++;
        flag('oversized staged blob requires separate review');
        cache.set(id,[]);
        continue;
      }
      const bytes=await git(root,['cat-file','blob',id],limit+1);
      if (bytes.length!==size) throw new Error('Incomplete staged blob.');
      const text=decodeText(bytes);
      if (text===null) result.binary++;
      else result.scanned++;
      cache.set(id,text===null?[]:scanText(text,file));
    }
    for (const finding of cache.get(id)) result.findings.push({...finding,file});
  }
  if (!before.equals(await snapshot())) throw new Error('Git index changed during review. Repeat the check.');
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const r=await scanIndex(process.cwd());
    console.log('Git index preflight | entries '+r.entries+' | unique text blobs '+r.scanned+
      ' | binary skipped '+r.binary+' | oversized '+r.oversized+' | findings '+r.findings.length);
    for (const item of r.findings)
      console.error('- '+JSON.stringify(item.file)+(item.line?':'+item.line:'')+' ['+item.kind+'] '+item.reason);
    if (r.findings.length) process.exitCode=1;
  } catch (error) {
    console.error('Git index preflight incomplete. '+error.message);
    process.exitCode=2;
  }
}
