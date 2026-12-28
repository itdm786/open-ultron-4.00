// Short high-frequency transients with a quiet interval and a cooldown.
// A clap only triggers the explicit welcome routine. No audio is stored.
export class DoubleClap {
 constructor(threshold=.1){
  this.threshold=threshold;this.floor=.01;this.pulse=-1;this.first=-1;this.quiet=0;this.until=0;
 }
 sample(t,peak,rms){
  if(t<this.until)return false;
  if(this.first>=0&&t-this.first>950)this.first=-1;
  const high=peak>=Math.max(this.threshold,this.floor*6)&&rms>=Math.max(.014,this.floor*2.2)&&peak/rms>1.6;
  if(high){
   if(this.pulse<0&&t-this.quiet>=65)this.pulse=t;
   this.quiet=t;return false;
  }
  if(this.pulse<0){
   this.floor=Math.max(.003,this.floor*.95+Math.min(rms,.09)*.05);return false;
  }
  if(t-this.quiet<40)return false;
  const at=this.pulse;this.pulse=-1;
  if(this.quiet-at>135){this.first=-1;return false}
  const gap=at-this.first;
  if(this.first>=0 && gap>=175 && gap<=830){
    this.first=-1;this.until=t+6000;return true;
  }
  if(this.first<0||gap>=175)this.first=at;
  return false;
 }
}
export async function listen(device,sensitivity,fire){
 const ctx=new AudioContext();let stream,tick;
 const stop=()=>{clearInterval(tick);stream?.getTracks().forEach(t=>t.stop());void ctx.close()};
 try{
  await ctx.resume();
  stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:device?{exact:device}:undefined,autoGainControl:false,noiseSuppression:false,echoCancellation:true}});
  const band=ctx.createBiquadFilter();band.type='highpass';band.frequency.value=1250;
  const analyser=ctx.createAnalyser();analyser.fftSize=1024;
  ctx.createMediaStreamSource(stream).connect(band).connect(analyser);
  const a=new Float32Array(1024);
  const detector=new DoubleClap({low:.18,normal:.10,high:.055}[sensitivity]);
  tick=setInterval(()=>{
    analyser.getFloatTimeDomainData(a);
    let sum=0,p=0;for(const x of a){sum+=x*x;p=Math.max(p,Math.abs(x))}
    if(detector.sample(performance.now(),p,Math.sqrt(sum/a.length)))fire();
  },14);
  return stop;
 }catch(e){stop();throw e}
}
export function paint(canvas,active){
 const c=canvas.getContext('2d');if(!c)return;
 c.scale(2,2);c.translate(210,210);
 const reduce=matchMedia('(prefers-reduced-motion: reduce)');
 const tau=Math.PI*2;
 let last=-100,t=0,power=0;
 function frame(now){
  requestAnimationFrame(frame);
  if(document.hidden||canvas.offsetHeight===0||now-last<(reduce.matches?1000:46))return;
  power+=((active()?1:0)-power)*.15;
  if(!reduce.matches)t+=Math.min(90,now-last)*.0004*(1+power*2);
  last=now;c.clearRect(-210,-210,420,420);
  const grad=c.createRadialGradient(0,0,20,0,0,209);grad.addColorStop(0,'#0064bd0e');grad.addColorStop(.52,'#009fe328');grad.addColorStop(1,'#0cacff00');
  c.fillStyle=grad;c.fillRect(-210,-210,420,420);
  for(let i=0;i<180;i++){
   const a=i*tau/180,r=158,dr=i%15?2:8;
   c.beginPath();c.moveTo(r*Math.cos(a),r*Math.sin(a));c.lineTo((r+dr)*Math.cos(a),(r+dr)*Math.sin(a));c.strokeStyle=i%15?'#2194cb77':'#70ddffab';c.lineWidth=.85;c.stroke();
   const b=i*2.4,d=145+50*Math.abs(Math.sin(i*42));c.fillStyle=i%7?'#39b7fa55':'#a2eeffbb';c.fillRect(d*Math.sin(b),d*Math.cos(b),1,1);
  }
  for(let i=0;i<7;i++){
   c.beginPath();c.arc(0,0,171+7*(i%2),i*.94+t*.3,i*.94+t*.3+.31+(i%3)*.28);
   c.strokeStyle=i%3?'#1a6a945c':'#24caff9f';c.lineWidth=.95;c.stroke();
  }
  for(let j=1;j<67;j++){
   const b=Math.PI*j/67,y=Math.cos(b),s=Math.sin(b);
   for(let i=0;i<170;i++){
    const a=i*tau/170+t*.57+.44*y+.16*Math.sin(b*5+t);
    const x=s*Math.cos(a),z=s*Math.sin(a);
    const r=(111+power*4)+(12+power*8)*Math.sin(4*b+1.5*t+1.1*x)*Math.cos(a*2.5+x)+8*Math.sin(a*3+2*t)*s+7*Math.cos(x*3+t*2);
    const dy=y*.95+z*.30,dz=z*.95-y*.30;
    const k=540/(540-r*dz);
    const u=(x*.96-dy*.27)*r*k,v=(dy*.96+x*.27)*r*k;
    const f=Math.max(.04,(dz+1)/2);
    c.fillStyle='rgba('+Math.floor(10+65*f*f)+','+Math.floor(157+92*f)+',255,'+(.055+.86*f*f)+')';
    const w=.85+1.1*f;c.fillRect(u,v,w,w);
   }
  }
 }
 requestAnimationFrame(frame);
}
