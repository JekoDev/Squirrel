import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

export async function checkPythonClient(origin, fixture) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(PATH|SystemRoot|TEMP|TMP|HOME|USERPROFILE|LD_LIBRARY_PATH|LANG)$/i.test(key)));
  const python=spawn(process.env.SQUIRREL_TEST_PYTHON || (process.platform==='win32'?'python':'python3'),
    ['-B','-m','unittest','discover','-s','tests','-v'],{cwd:'clients/python',windowsHide:true,timeout:45000,
      env:{...env,PYTHONPATH:'',SQUIRREL_PYTHON_FIXTURE:origin}});
  let log='';
  for (const pipe of [python.stdout,python.stderr]) pipe.on('data',data=>{log+=data;});
  const closed=once(python,'close');
  python.stdin.end(JSON.stringify(fixture)+'\n');
  const [code]=await closed;
  assert.equal(code,0,log);
  assert.match(log,/test_live_session.*ok/);
}
