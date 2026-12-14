(()=>{
  if(!document.querySelector('form, .topbar')||location.hostname!=='127.0.0.1')return;
  if(window.probeStarted)return window.probeResult;
  window.probeStarted=true;
  const mode=__MODE__;
  (async()=>{
    const api=(path,init)=>fetch('/api/v1/auth/'+path,init);
    const before=await api('me');
    if(mode==='anonymous')return before.status===401?'ok':'unexpected session';
    if(mode==='login'){
      if(before.status!==401)return 'already signed in';
      const r=await api('login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({username:'tester',password:__PASS__})});
      if(!r.ok)return 'login '+r.status;
      return (await api('me')).ok?'ok':'missing session';
    }
    if(!before.ok)return 'session lost';
    if(mode==='logout'){
      const r=await api('logout',{method:'POST',headers:{'x-csrf-token':(await before.json()).csrfToken}});
      if(!r.ok)return 'logout '+r.status;
      return (await api('me')).status===401?'ok':'logout failed';
    }
    return mode==='resume'?'ok':'invalid mode';
  })().then(result=>window.probeResult=result).catch(()=>window.probeResult='request failed');
})()
