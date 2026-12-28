// Only the authenticated local endpoint or a local OS voice may read a reply.
export const testLine='أَنَا جَارْفِيس. هَلْ تَسْمَعُنِي بِوُضُوح؟';

export function phrases(text){
 const clean=text.replace(/```[\s\S]*?(?:```|$)/g,' ')
   .replace(/https?:\/\/\S+|\S+@\S+\.\S+/gi,' ')
   .replace(/[*#_`|<>]/g,' ').replace(/\s+/gu,' ').trim().slice(0,1500);
 const result=[];
 let rest=clean;
 while(rest){
   const max=result.length?142:90;
   let end=Math.min(max,rest.length);
   if(rest.length>max){
     const head=rest.slice(0,max);
     end=Math.max(...['. ','! ','؟ ','، ','؛ '].map(s=>head.lastIndexOf(s)))+1;
     if(end<25)end=head.lastIndexOf(' ');
     if(end<1)end=max;
     if(/[\uD800-\uDBFF]/.test(rest[end-1]))end--;
   }
   const part=rest.slice(0,end).trim();
   if(/[\p{L}\p{N}]/u.test(part))result.push(part);
   rest=rest.slice(end).trimStart();
 }
 return result;
}

export function summary(reply){
 if(!reply.sections?.length)return reply.text||'';
 // Never read account subjects, calendar details or notification contents.
 const available=reply.sections.filter(s=>s.status==='ok');
 const count=available.reduce((n,s)=>n+(s.total??s.items?.length??0),0);
 return !available.length?'راجع ربط الحسابات على الشاشة.':
  count?'لديك '+count+' من العناصر. التفاصيل على الشاشة.':'لا توجد عناصر جديدة في الحسابات المتاحة.';
}

function bounded(task,ms){
 let timer;
 return Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),ms)})])
   .finally(()=>clearTimeout(timer));
}

export function localVoice(synth,signal){
 return new Promise(resolve=>{
   if(!synth||signal.aborted)return resolve(null);
   function finish(v){
     clearTimeout(timer);
     signal.removeEventListener('abort',cancel);
     synth.removeEventListener?.('voiceschanged',scan);
     resolve(v);
   }
   function scan(){
     const voice=synth.getVoices().find(v=>v.localService===true&&/^ar(?:[-_]|$)/i.test(v.lang));
     if(voice)finish(voice);
   }
   const cancel=()=>finish(null);
   const timer=setTimeout(cancel,1400);
   signal.addEventListener('abort',cancel,{once:true});
   synth.addEventListener?.('voiceschanged',scan);
   scan();
 });
}

function nativePlay(env,voice,text,signal,started){
 const synth=env.speechSynthesis;
 return new Promise((resolve,reject)=>{
   if(signal.aborted)return resolve();
   const u=new env.SpeechSynthesisUtterance(text);
   u.voice=voice;u.lang=voice.lang;u.volume=1;
   function finish(failed=false){
     clearTimeout(timer);signal.removeEventListener('abort',cancel);
     u.onstart=u.onend=u.onerror=null;
     if(failed||signal.aborted)synth.cancel();
     if(failed)reject(Error('voice'));else resolve();
   }
   const cancel=()=>finish(),timeout=()=>finish(true);
   let timer=setTimeout(timeout,4500);
   u.onstart=()=>{clearTimeout(timer);timer=setTimeout(timeout,60000);started()};
   u.onend=cancel;u.onerror=timeout;
   signal.addEventListener('abort',cancel,{once:true});
   try{if(synth.paused)synth.resume();synth.speak(u)}catch{finish(true)}
 });
}

function playNode(node,seconds,signal){
 return new Promise((resolve,reject)=>{
   if(signal.aborted){node.disconnect();return resolve()}
   function end(failed=false){
     clearTimeout(timer);node.onended=null;
     signal.removeEventListener('abort',stop);
     if(failed||signal.aborted){try{node.stop()}catch{}}
     node.disconnect();
     if(failed)reject(Error('output'));else resolve();
   }
   const stop=()=>end();
   const timer=setTimeout(()=>end(true),seconds*1000+4000);
   signal.addEventListener('abort',stop,{once:true});
   node.onended=stop;
   try{
     node.start();
     if(!node.buffer)node.stop(node.context.currentTime+seconds);
   }catch{end(true)}
 });
}

export function createSpeech({request,change,report,env=window}){
 let ctx,current;
 function stop(){
   if(!current)return;
   current.abort();current=null;change('idle');
 }
 async function unlock(){
   const Audio=env.AudioContext||env.webkitAudioContext;
   if(!Audio)throw Error('Web Audio');
   if(!ctx||ctx.state==='closed')ctx=new Audio();
   if(ctx.state!=='running')await bounded(ctx.resume(),1600);
   if(ctx.state!=='running')throw Error('autoplay');
   return ctx;
 }
 const prime=()=>{void unlock().catch(()=>{})};
 async function prepare(text,signal){
   try{
     const c=await unlock();
     if(signal.aborted)return;
     const bytes=await bounded(request(text,signal),39000);
     if(signal.aborted)return;
     const buffer=await bounded(c.decodeAudioData(bytes),6000);
     if(!buffer.length||buffer.duration<=0)throw Error('empty');
     return {buffer};
   }catch(err){
     // Respect rejected or unauthorised text, even if a second engine is available.
     if(signal.aborted)return;
     if(err.status>=400&&err.status<500)return {blocked:true};
     const voice=await localVoice(env.speechSynthesis,signal).catch(()=>null);
     return {voice};
   }
 }
 async function start(text,tone=false){
   stop();
   const parts=tone?[]:phrases(text);
   if(!tone&&!parts.length)return;
   const task=new AbortController(),signal=task.signal;
   current=task;change('loading');
   try{
     if(tone){
       const c=await unlock();if(signal.aborted)return;
       const osc=c.createOscillator(),gain=c.createGain(),now=c.currentTime;
       osc.frequency.value=520;gain.gain.setValueAtTime(0,now);
       gain.gain.linearRampToValueAtTime(.18,now+.025);
       gain.gain.linearRampToValueAtTime(0,now+.46);
       osc.connect(gain);gain.connect(c.destination);
       change('tone');
       try{await playNode(osc,.49,signal)}finally{gain.disconnect()}
       if(!signal.aborted)report('إذا ما سمعت النغمة، راجع جهاز الإخراج وكتم المتصفح في خالط الصوت في ويندوز.');
       return;
     }
     let next=prepare(parts[0],signal);
     for(let i=0;i<parts.length;i++){
       const ready=await next;
       if(signal.aborted)return;
       if(ready.blocked){report('تعذّر قراءة هذا الجزء. راجع النص أو أعد فتح جارفيس.',true);return}
       if(ready.buffer){
         const c=await unlock();if(signal.aborted)return;
         const node=c.createBufferSource();node.buffer=ready.buffer;node.connect(c.destination);
         change('speaking');
         // Prepare at most one more phrase while the current one is audible.
         if(i+1<parts.length)next=prepare(parts[i+1],signal);
         await playNode(node,node.buffer.duration,signal);
       }else{
         if(!ready.voice)throw Error('no voice');
         next=Promise.resolve(ready);
         await nativePlay(env,ready.voice,parts[i],signal,()=>change('native'));
       }
       if(signal.aborted)return;
     }
   }catch{
     if(!signal.aborted)report(tone?'تعذّر تشغيل النغمة. اسمح بالصوت في المتصفح ثم أعد الاختبار.':'تعذّر تشغيل الكلام. اضغط «اختبار الصوت» أو جرّب «اختبار السماعة» في الإعدادات. تأكّد من فك ضغط المجلد بالكامل.',true);
   }finally{if(current===task)stop()}
 }
 return {prime,stop,say:text=>start(text),tone:()=>start('',true),get active(){return !!current}};
}
