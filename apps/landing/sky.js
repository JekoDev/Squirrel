// Paint the landscape only on resize. The canvas stays still while the light drifts.
const sky = document.querySelector('.sky');
const canvas = sky.querySelector('canvas');
const ctx = canvas.getContext('2d');
function paint() {
  const w = sky.clientWidth, h = sky.clientHeight;
  const cover = sky.hasAttribute('data-cover');
  const scale = Math.min(2,devicePixelRatio);
  canvas.width = w*scale;
  canvas.height = h*scale;
  ctx.scale(scale,scale);
  let seed = 449;
  function rand() { seed = (seed*16807)%2147483647; return seed/2147483647; }
  for (let i=0;i<w*.55;i++) {
    const x = rand()*w, y = rand()*h*.76, r = rand()**4*1.25+.28;
    ctx.fillStyle = 'rgba(217,255,247,'+(.2+rand()*.65)+')';
    ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
    if (r>1.45) {
      ctx.fillRect(x-4,y-.3,8,.6);
      ctx.fillRect(x-.3,y-4,.6,8);
    }
  }
  const lights = document.createElement('canvas');
  lights.width = canvas.width;
  lights.height = canvas.height;
  const brush = lights.getContext('2d');
  brush.scale(scale,scale);
  for (let layer=0;layer<3;layer++) {
    for(let x=0;x<w;x++){
      const u=x/w, side=Math.abs(u-.5)*2;
      const wave=Math.sin(u*11+layer*2)*.095+Math.sin(u*27+layer)*.019+Math.sin(u*56)*.007;
      const bottom=h*((cover ? .49-.16*side : .62-.31*side)+wave+layer*.065);
      const height=h*(.31+rand()*.17+.09*Math.sin(u*31));
      const g=brush.createLinearGradient(x,bottom-height,x,bottom+20);
      g.addColorStop(0,'transparent');
      g.addColorStop(.4,'#4345ee');
      g.addColorStop(.72,'#00bcdb');
      g.addColorStop(.94,layer===1?'#77ffb6':'#00ffbb');
      g.addColorStop(1,'transparent');
      brush.globalAlpha=(cover ? .47+side**2*.4 : .07+side**2*.8)*(.44+.5*rand()+.14*Math.sin(x*.31));
      brush.fillStyle=g;
      brush.fillRect(x,bottom-height,1,height+20);
    }
  }
  ctx.globalCompositeOperation='screen';
  for (const blur of [20,2]) {
    ctx.filter='blur('+blur*scale+'px)';
    ctx.drawImage(lights,0,0,w,h);
  }
  ctx.filter='none';
  ctx.globalCompositeOperation='source-over';
  function pine(x,y,size) {
    ctx.beginPath();
    ctx.moveTo(x,y-size);
    for(let sign of [1,-1]){
      ctx.moveTo(x,y-size);
      for(let j=1;j<=16;j++){
        const dy=size*j/16, dx=dy*sign*(.09+.1*rand());
        ctx.lineTo(x+dx,y-size+dy);
        ctx.lineTo(x+dx*.38,y-size+dy*.94);
      }
      ctx.lineTo(x,y);
    }
    ctx.fill();
  }
  for(let layer=0;layer<4;layer++){
    ctx.fillStyle=['#145052','#0a363c','#08232b','#06161c'][layer];
    let noise=0;
    for(let x=0;x<w;x++){
      noise=noise*.97+rand()*3-1.5;
      const u=x/w;
      const y=h*(.76+layer*.065-.24*Math.abs(2*u-1)+.04*Math.sin(u*21+layer*4))+noise;
      ctx.fillRect(x,y,1,h-y);
      if(layer>0 && rand()<.28) pine(x,y+5,(12+rand()**3*40)*layer*.72);
    }
  }
  for(let x of [.013,.046,.078,.933,.98]) pine(w*x,h*.8, h*(.26+rand()*.22));
}
new ResizeObserver(paint).observe(sky);
