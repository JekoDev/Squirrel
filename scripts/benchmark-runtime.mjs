import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';

export async function digest(file) {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Device totals include other processes. Never attribute a change in free
// memory to this model. The runtime logs its own buffer sizes separately.
async function monitorGpu() {
  const info=execFileSync('nvidia-smi',['-i','0','--query-gpu=name,driver_version,memory.total,memory.free',
    '--format=csv,noheader,nounits'],{windowsHide:true,encoding:'utf8'}).trim().split(/,\s*/);
  const [name,driver,total,free]=info;
  if (!name || !(Number(free)>=2048)) throw Error('The eight-layer profile requires at least 2048 MiB free on GPU 0.');
  const stats={name,driver,totalMiB:Number(total),freeBeforeMiB:Number(free),peakDeviceUsedMiB:null,samples:0,
    intervalMs:500,reportedBuffers:[]};
  const sampler=spawn('nvidia-smi',['-i','0','--query-gpu=memory.used','--format=csv,noheader,nounits','-lms','500'],
    {windowsHide:true,stdio:['ignore','pipe','ignore']});
  let pending='';
  sampler.stdout.on('data',data=>{
    const lines=(pending+data).split(/\r?\n/);
    pending=lines.pop();
    for (const line of lines) if (/^\d+$/.test(line.trim())) {
      stats.samples++;
      stats.peakDeviceUsedMiB=Math.max(stats.peakDeviceUsedMiB??0,Number(line));
    }
  });
  const closed=once(sampler,'close').catch(()=>[]);
  const stop=()=>sampler.kill();
  process.once('exit',stop);
  return {stats,async close(){stop();await closed;process.removeListener('exit',stop);}};
}

export async function withRuntime(modelFile, run, profile='cpu', alias='squirrel-bench') {
  if (!['cpu','vulkan8'].includes(profile)) throw Error('Expected cpu or vulkan8');
  const gpu=profile==='vulkan8';
  const file=resolve(modelFile);
  if (!file.toLowerCase().endsWith('.gguf') || !statSync(file).isFile()) throw Error('Expected a local GGUF file');
  const model={file:basename(file),bytes:statSync(file).size,sha256:await digest(file)};
  const listener=createServer();
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(done=>listener.close(done));
  const key=randomBytes(32).toString('hex');
  const env={LLAMA_API_KEY:key};
  for (const k of ['PATH','SystemRoot','TEMP','TMP','HOME','USERPROFILE','LD_LIBRARY_PATH'])
    if (process.env[k]) env[k]=process.env[k];
  const options=['--offline','--alias',alias,'--no-webui','--no-slots','--no-mmproj',
    '--device',gpu?'Vulkan0':'none','-ngl',gpu?'8':'0','--threads','8','--threads-batch','8','--parallel','1','--ctx-size','4096',
    '--cache-ram','0','--no-cache-prompt','--seed','42','--reasoning','off','--jinja'];
  const version=spawn('llama-server',['--version'],{env,windowsHide:true});
  if (gpu) options.push('--verbosity','4','--log-colors','off');
  let runtime='';
  for (const pipe of [version.stdout,version.stderr]) pipe.on('data',data=>runtime+=data);
  await once(version,'close');
  const config={profile,model,runtime:runtime.trim(),options,platform:os.platform(),release:os.release(),arch:os.arch(),
    cpu:os.cpus()[0].model,logicalCpus:os.cpus().length,ramBytes:os.totalmem(),node:process.version};
  const monitor=gpu ? await monitorGpu() : null;
  if (monitor) config.gpu=monitor.stats;
  const start=performance.now();
  const child=spawn('llama-server',['--host','127.0.0.1','--port',String(port),'-m',file,...options],
    {env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let log='';
  for (const stream of [child.stdout,child.stderr]) {
    let tail='';
    stream.on('data',buf=>{
    log=(log+buf).slice(-1800);
    if (!monitor) return;
    const lines=(tail+buf).split(/\r?\n/);
    tail=lines.pop().slice(-1024);
    for (const line of lines) {
      if (process.env.SQUIRREL_BENCH_DIAGNOSTICS==='1' && /offload|buffer size|Vulkan0/i.test(line))
        console.log(line.replaceAll(key,'[redacted]').replaceAll(file,'[model]'));
      const buffer=/Vulkan0\s+([a-z0-9_ ]{1,40}?)\s+buffer size\s*=\s*([0-9.]+) MiB/i.exec(line);
      if (buffer && config.gpu.reportedBuffers.length<50)
        config.gpu.reportedBuffers.push({kind:buffer[1].trim(),mib:Number(buffer[2])});
      const layers=/offloaded (\d+)\/(\d+) layers to GPU/.exec(line);
      if (layers) config.gpu.offloadedLayers=Number(layers[1]);
    }
    });
  }
  const exited=once(child,'close').catch(()=>[]);
  const stop=()=>{ if (child.exitCode===null && !child.killed) child.kill(); };
  process.once('exit',stop);
  const base='http://127.0.0.1:'+port;
  try {
    await once(child,'spawn');
    for (;;) {
      if (child.exitCode!==null || performance.now()-start>120000) throw Error('Local runtime did not start. '+log.replaceAll(key,'[redacted]'));
      const response=await fetch(base+'/v1/models',{headers:{authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(1500)}).catch(()=>null);
      if (response?.ok && (await response.json()).data?.some(row=>row.id===alias)) break;
      await delay(250);
    }
    config.startupMs=Math.round(performance.now()-start);
    if (gpu && !config.gpu.offloadedLayers && !config.gpu.reportedBuffers.length)
      throw Error('Could not confirm GPU offload from the local runtime.');
    const result=await run({base,key,config});
    if (process.platform==='win32') {
      const stats=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        'Get-Process -Id '+child.pid+' | Select-Object PeakWorkingSet64,CPU | ConvertTo-Json -Compress'],{windowsHide:true});
      const {PeakWorkingSet64,CPU}=JSON.parse(stats.toString());
      config.serverPeakWorkingSetBytes=PeakWorkingSet64;
      config.serverCpuSeconds=CPU;
    }
    return result;
  } finally {
    stop();
    await exited;
    await monitor?.close();
    process.removeListener('exit',stop);
  }
}
