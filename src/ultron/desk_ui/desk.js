import {$,el,btn,icon,field,select,open,close,api,info,fail,modal,panel,titles,statuses} from './base.js';
import {accounts,sync,details} from './accounts.js';
import {paint,listen} from './voice.js';
import {createSpeech,summary,testLine} from './speech.js';
import {control,renderPC} from './computer.js';

const apps={gmail:'Gmail',calendar:'Google Calendar',github:'GitHub',spotify:'Spotify',drive:'Drive',whatsapp:'WhatsApp Web',code:'VS Code',cursor:'Cursor',explorer:'الملفات',notepad:'المفكرة',calculator:'الحاسبة',tasks:'مدير المهام'};
let profile={routine:[]},items=[],models={models:[],download:{}},ready=false,busy=false,live='',agent=false,jobTimer,jobText,controller,clapStop,mic,activeAlert,conversation=[],modelCheck;
let session=sessionStorage.getItem('jarvis.chat')||crypto.randomUUID().replaceAll('-','');
sessionStorage.setItem('jarvis.chat',session);
const seen=new Set(),query=$('query'),chat=$('chat');
let soundPhase='idle',savingVoice=false;
const speaker=createSpeech({
 request:(text,signal)=>api('speech',{text},{audio:true,signal}),
 change:phase=>{soundPhase=phase;paintSound()},
 report:info
});
function paintSound(){
 const busy=soundPhase!=='idle';
 $('voiceSwitch').disabled=!ready||savingVoice;
 $('voiceSwitch').dataset.busy=String(busy);
 $('voiceLabel').textContent=busy?'إيقاف الصوت':profile.speak?'اختبار الصوت':'فعّل الصوت';
 $('voiceSwitch').title=busy?'أوقف القراءة الحالية':profile.speak?'القراءة مفعّلة. اضغط لسماع تجربة.':'تفعيل قراءة الردود وسماع تجربة';
 if($('soundStop'))$('soundStop').hidden=!busy;
 if($('soundState'))$('soundState').textContent=({
   idle:'جاهز للاختبار',loading:'جارٍ تجهيز الصوت…',speaking:'يتحدث جارفيس بالصوت المدمج',
   native:'يتحدث جارفيس بصوت الجهاز المحلي',tone:'تشغيل نغمة الاختبار'
 })[soundPhase];
}
function announce(out,text){
 if(!text||!out.isConnected)return;
 const parent=out.parentElement;
 parent.querySelector('.replay')?.remove();
 const replay=btn('اسمع الرد',()=>mic?info('أوقف الإملاء أولاً.'):speaker.say(text),'replay');
 replay.prepend(icon('sound'));parent.append(replay);
 if(profile.speak&&!mic)void speaker.say(text);
}
async function tryVoice(){
 if(mic)return info('أوقف الإملاء أولاً.');
 speaker.prime();
 if(!profile.speak){
   savingVoice=true;paintSound();
   try{profile=await api('profile',{...profile,speak:true})}
   finally{savingVoice=false;paintSound()}
 }
 void speaker.say(testLine);
 void checkOutput(true);
}
async function checkOutput(warn=false){
 try{
   const status=await api('speech/status');
   const level=status.output||'';
   if($('soundOutput'))$('soundOutput').textContent=(status.bundled?'الصوت العربي المدمج متوفر':'سيحاول جارفيس استخدام صوت عربي محلي من المتصفح')+(level?' · '+level:'');
   if(warn&&(/مكتوم| 0%|تعذّر/.test(level)))info(level+' · راجع جهاز الإخراج أو اكتب «فك الكتم» إذا كان الصوت مكتوماً.',true);
 }catch{if($('soundOutput'))$('soundOutput').textContent='تعذّر فحص الإخراج. جرّب نغمة السماعة.'}
}
function soundPanel(voice){
 const box=el('section'),row=el('div',null,'row'),state=el('p'),device=el('small','جارٍ فحص المخرج…');
 box.id='soundPanel';state.id='soundState';device.id='soundOutput';state.setAttribute('role','status');
 const stop=btn('إيقاف الصوت',speaker.stop);stop.id='soundStop';
 row.append(btn('اختبار صوت جارفيس',()=>mic?info('أوقف الإملاء أولاً.'):speaker.say(testLine)),
   btn('اختبار السماعة',()=>{if(mic)return info('أوقف الإملاء أولاً.');void checkOutput();return speaker.tone()}),stop);
 box.append(el('h3','الصوت'),voice.label,row,state,device,
   el('small','إذا ما سمعت النغمة، تأكد من سماعة الإخراج ومستوى صوت المتصفح في خالط الصوت في ويندوز. تقدر تكتب «افتح إعدادات الصوت».'));
 panel.append(box);paintSound();void checkOutput();
}
$('voiceSwitch').onclick=()=>speaker.active?speaker.stop():tryVoice().catch(fail);
for(const gesture of ['pointerdown','keydown','touchend'])document.addEventListener(gesture,()=>{
 if(profile.speak)speaker.prime();
},{capture:true,passive:true});
const examples=['ملخص اليوم','اقرأ بريدي','مواعيدي','آخر ملفاتي','إشعارات GitHub','عندي ١٢ طلب والهدف ١٦','ذكّرني بعد ١٥ دقيقة بمراجعة الطلبات','ذكرني بكرة 08:30 بالاجتماع','احفظ اجتماع الفريق يوم الأحد','افتح الحاسبة','افتح واتساب','جهز المكتب','ملاحظاتي','تذكيراتي'];
const formatter=new Intl.DateTimeFormat('ar-EG-u-nu-latn',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const dueLabel=ts=>formatter.format(new Date(ts*1000));
function tick(){
 const d=new Date();$('time').textContent=d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
 $('date').textContent=d.toLocaleDateString('ar-EG-u-nu-latn',{weekday:'long',day:'numeric',month:'long'});
 $('greet').textContent=(d.getHours()<12?'صباح الخير':'مساء الخير')+(profile.name?' يا '+profile.name:'');
 if(activeAlert)return;
 const item=items.find(i=>i.due&&i.due<=d.getTime()/1000&&!seen.has(i.id));if(!item)return;
 seen.add(item.id);activeAlert=item;
 $('alert').hidden=false;
 $('alert').replaceChildren(el('strong','حان وقت التذكير · '+item.text),btn('تم',()=>remove(item)),btn('إخفاء',dismiss));
 if(profile.speak&&!mic)void speaker.say('تذكير. '+item.text);
 if(window.Notification?.permission==='granted'){
  try{new Notification('JARVIS',{body:item.text,tag:'jarvis-'+item.id})}catch{}
 }
}
function dismiss(){activeAlert=null;$('alert').hidden=true}
function display(){
 paintSound();
 const hasModel=models.models.includes(profile.model)?profile.model:models.models[0];
 $('status').textContent=!ready?'جارٍ الاتصال':$('mode').value==='Hermes'?'Hermes':hasModel||'الأوامر المحلية';
 $('hint').textContent=$('mode').value==='Hermes'?'تُرسل المهام بعد مراجعتك إلى بوابة Hermes.':models.download.state==='running'?'تنزيل النموذج · '+models.download.percent+'٪':hasModel?'المحادثة على جهازك. الحسابات تتصل بخدماتها عند الطلب.':'فعّل نموذج المحادثة المجاني من إعدادات الذكاء ‹';
 if($('mode').value==='device')$('hint').textContent='وضع المعاينة · راجع أوامر الجهاز قبل تنفيذها';
 $('send').hidden=busy;$('send').disabled=!query.value.trim()||!ready||busy;$('stop').hidden=!busy;
 for(const id of ['brief','mail','mode','reset','welcome','computer'])$(id).disabled=busy||!ready;
}
function list(kind){
 const rows=items.filter(i=>i.kind===kind);$(kind+'Count').textContent=rows.length;
 const root=$(kind+'s');root.replaceChildren();
 if(!rows.length)root.append(el('p',kind==='note'?'اكتب «احفظ» وبعدها المعلومة الداير جارفيس يتذكّرها.':'ما عندك تذكيرات حالياً.'));
 for(const item of rows){
   const line=el('div',null,'entry');const content=el('div',item.text);content.dir='auto';
   if(item.due)content.append(el('time',dueLabel(item.due)));
   const action=btn('',()=>item.due?remove(item):confirmAction('حذف الملاحظة',item.text,'تأكيد الحذف',()=>remove(item)));
   action.setAttribute('aria-label',item.due?'إكمال التذكير':'حذف الملاحظة');action.append(icon(item.due?'check':'trash'));line.append(action,content);root.append(line);
 }
}
async function remove(item){
 await api('remove',{id:item.id});if(activeAlert?.id===item.id)dismiss();await overview();
}
async function overview(){
 const data=await api('overview');profile=data.profile;items=data.items;agent=data.hermes;ready=true;
 if(!busy&&!live&&data.handle){live=data.handle;busy=true;jobText=begin('Hermes');track()}
 list('note');list('reminder');tick();display();
}
async function refresh(){
 try{await overview();await sync()}
 catch(e){
  ready=false;display();
  if(e.message==='Owner lock is on'){
   if(modal.open&&$('ownerKey'))return;
   open('قفل المالك');const key=field('مفتاح المالك','password');key.input.id='ownerKey';
   panel.append(el('p','استخدم ملف owner.key من مجلد الإعدادات. المفتاح محفوظ للجلسة فقط.'),key.label,btn('فتح المكتب',()=>{sessionStorage.setItem('jarvis.owner',key.input.value.trim());close();init()},'primary'));
  }else fail(e)
 }
}
async function loadModels(){
 clearTimeout(modelCheck);
 try{
  models=await api('engines');display();
  if($('modelList'))modelPanel();
 }catch(e){if(ready)fail(e)}
 if(!models.available||models.download.state==='running')modelCheck=setTimeout(loadModels,2400);
}
async function init(){await refresh();if(ready)void loadModels()}
function confirmAction(title,text,label,fn){
 open(title);panel.append(el('p',text),btn(label,async()=>{close();await fn()},'primary'));
}
function begin(q){
 $('intro').hidden=true;chat.hidden=false;
 const a=el('article'),bubble=el('div',q,'ask');bubble.dir='auto';
 const name=el('b',live?'HERMES':'JARVIS');name.append(icon('star'));
 const out=el('div','جارفيس بيجهّز الرد…','answer');out.dir='auto';
 a.append(bubble,name,out);chat.append(a);if(chat.childElementCount>50)chat.firstElementChild.remove();
 scrollEnd();return out;
}
function scrollEnd(){chat.scrollTop=chat.scrollHeight}
function show(out,r){
 out.textContent=r.text||'';const parent=out.parentElement;
 if(r.type==='app'){
  const action=btn('تأكيد الفتح',async()=>{await api('launch',{app:r.app,confirmed:true});action.remove();info('أرسلت طلب الفتح.');announce(out,'أرسلت طلب الفتح.')});parent.append(action)
 }
 if(r.type==='welcome')parent.append(btn('ابدأ الترحيب',welcome));
 if(r.sections)for(const s of r.sections){
   const block=el('section');block.append(el('strong',titles[s.source]+(s.total==null?'':' · '+s.total)));
   if(s.status!=='ok')block.append(btn(s.source==='whatsapp'&&s.status==='unavailable'?'تحقق من الجلسة في الهاتف':statuses[s.status]+' ‹',()=>details(['inbox','calendar','drive'].includes(s.source)?'google':s.source)));
   else if(!s.items.length)block.append(el('p','لا توجد عناصر حالياً.'));
   else for(const i of s.items){
    const p=el('p');p.append(el('bdi',i.title),el('small',i.detail));block.append(p);
   }
   parent.append(block);
 }
 announce(out,summary(r));
 scrollEnd()
}
async function ask(q,mode='JARVIS',appName){
 if(busy||!ready||!q.trim())return;
 q=q.trim();
 if(mode==='Hermes'){
  if(!agent){settings();return}
  confirmAction('مراجعة مهمة Hermes','سيرسل نص الطلب للوكيل، ويمكن أن يستخدم أدواته أو مزوّداً مدفوعاً وفق إعداداتك. طلبك هو «'+q+'»','إرسال المهمة إلى Hermes',async()=>{
   if(busy)return;busy=true;display();
   try{
    const r=await api('hermes/start',{text:q,session,confirmed:true});
    live=r.handle;query.value='';jobText=begin(q);track()
   }catch(e){busy=false;display();fail(e)}
  });return
 }
 speaker.stop();busy=true;query.value='';display();const out=begin(q);
 controller=new AbortController();
 try{
  const endpoint=mode==='device'?'pc/preview':mode==='installed'?'pc/installed':'ask';
  const payload=mode==='device'?{text:q}:mode==='installed'?{text:appName}:{text:q,history:conversation};
  const result=await api(endpoint,payload,{signal:controller.signal,onText:t=>{out.textContent=t;scrollEnd()}});
  if(result.type==='pc')await renderPC(out,result,scrollEnd,()=>control(ask,editCommand,'برامجي'),text=>announce(out,text));
  else show(out,result);
  // Only free-text model conversations enter subsequent prompts. Never include account reads.
  if(result.type==='model')conversation=[...conversation,{role:'user',content:q.slice(-2000)},{role:'assistant',content:result.text.slice(-2000)}].slice(-8);
  if(result.type==='local')await overview();
 }catch(e){
  out.classList.add('error');out.textContent=controller.signal.aborted?'توقف انتظار الرد. راجع الجهاز قبل تكرار أي أمر.':e.message;
  if(e.message.includes('النموذج')||e.message.includes('نموذج'))out.parentElement.append(btn('إعداد الذكاء',settings));scrollEnd()
 }finally{controller=null;busy=false;display()}
}
let polling=false,stopRequested=false;
function track(){clearTimeout(jobTimer);jobTimer=setTimeout(poll,1300)}
async function poll(){
 if(!live||polling)return;polling=true;
 try{
  const stop=stopRequested;stopRequested=false;
  const r=await api('hermes/status',{handle:live,stop});
  if(r.done){
   live='';busy=false;stopRequested=false;
   show(jobText,{type:'hermes',text:r.text||({completed:'اكتملت المهمة.',failed:'تعذّر إكمال المهمة.'}[r.status]||'توقّفت المهمة.')});display()
  }else jobText.textContent=r.status==='waiting'?'المهمة تحتاج موافقتك في Hermes. لم تتم الموافقة تلقائياً.':'Hermes يعمل على مهمتك…';
 }catch(e){jobText.textContent=e.message}
 finally{polling=false;if(live)track()}
}
function add(kind){
 const reminder=kind==='reminder';
 open(reminder?'تذكير جديد':'ملاحظة جديدة');
 const form=el('form',null,'form'),f=field('النص');f.input.maxLength=400;f.input.required=true;form.append(f.label);
 const d=new Date(Date.now()+1800000);const date=field('الموعد حسب توقيت جهازك','datetime-local',new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16));
 if(reminder){
  date.input.required=true;form.append(date.label,el('p','خلّي جارفيس مفتوح عشان تستلم التنبيهات. المواعيد الفاتتك حتظهر عند الفتح.'));
  if(window.Notification?.permission==='default')form.append(btn('تفعيل إشعارات سطح المكتب',async()=>info(await Notification.requestPermission()==='granted'?'تم التفعيل.':'التنبيه داخل المكتب فقط.')));
 }
 const b=el('button','حفظ','primary');form.append(b);panel.append(form);f.input.focus();
 form.onsubmit=async e=>{
  e.preventDefault();b.disabled=true;
  try{await api('items',{kind,text:f.input.value,due:reminder?Math.floor(+new Date(date.input.value)/1000):null});close();await overview()}
  catch(e){fail(e)}finally{b.disabled=false}
 }
}
function settings(){
 open('إعدادات الذكاء');
 const m=el('div',null,'stack');m.id='modelList';
 const notes=field('استخدم أحدث ١٠ ملاحظات في المحادثة المحلية','checkbox'),voice=field('اقرأ الردود والتذكيرات والترحيب تلقائيًا','checkbox');
 for(const f of [notes,voice])f.label.className='check';
 notes.input.checked=profile.notes;voice.input.checked=profile.speak;
 soundPanel(voice);
 panel.append(m,notes.label,btn('حفظ التفضيلات',async()=>{
  const model=$('modelName')?.value||'';
  profile=await api('profile',{...profile,notes:notes.input.checked,speak:voice.input.checked,model});if(!profile.speak)speaker.stop();close();display()
 },'primary'),el('hr'),el('h3','Hermes Agent · اختياري'),el('p','اربط بوابتك المحلية على 127.0.0.1:8642 للمهام المتقدمة. قد تستخدم خدمات خارجية حسب إعدادك. المفتاح لهذه الجلسة فقط.'));
 if(agent)panel.append(btn('فصل Hermes',async()=>{await api('hermes/connect',{key:''});$('mode').value='JARVIS';await overview();settings()}));
 else{
  const key=field('مفتاح API_SERVER_KEY','password');key.input.dir='ltr';
  panel.append(key.label,btn('تحقق واربط Hermes',async()=>{
   const value=key.input.value.trim();key.input.value='';if(!value)return info('أدخل المفتاح أولاً.');
   await api('hermes/connect',{key:value});await overview();settings();info('تم التحقق من البوابة.')
  }));
 }
 modelPanel();void loadModels();
}
function modelPanel(){
 const root=$('modelList');if(!root)return;
 const chosen=$('modelName')?.value||profile.model;
 const head=el('div',null,'row');head.append(el('h3','النموذج المحلي'),btn('تحديث',loadModels));root.replaceChildren(head);
 if(!models.available){root.append(el('p','بانتظار المحرك المحلي. إذا طال الانتظار شغّل Check JARVIS.cmd من مجلد البرنامج.'));return}
 if(models.models.length){
  const list=Object.fromEntries(models.models.map(n=>[n,n]));
  const f=select('نموذج المحادثة',list,models.models.includes(chosen)?chosen:models.models[0]);f.input.id='modelName';root.append(f.label);
 }
 if(models.download.state==='running'){
  const p=el('progress');p.max=100;p.value=models.download.percent;
  root.append(el('p','جارٍ تنزيل '+models.download.model+' · '+p.value+'٪. خلّي التطبيق مفتوح.'),p);return;
 }
 if(models.download.state==='failed')root.append(el('p','لم يكتمل التنزيل. راجع الإنترنت ومساحة التخزين وحاول مجدداً.','error'));
 const choices=['qwen3.5:4b','qwen3.5:2b'].filter(n=>!models.models.includes(n));
 if(choices.length){
  root.append(el('p','يكفي نموذج واحد. 4B أفضل للعربية و2B أخف على المعالج. اترك ٤ جيجابايت فارغة للنموذج الأكبر. التنزيل مرة واحدة.'));
  const row=el('div',null,'row');root.append(row);
  for(const name of choices)row.append(btn(name.endsWith('4b')?'تنزيل Qwen 4B · دقة أعلى':'تنزيل Qwen 2B · أخف',async()=>{
   row.querySelectorAll('button').forEach(b=>b.disabled=true);
   try{models.download=await api('pull',{model:name,confirmed:true});modelPanel();void loadModels()}catch(e){modelPanel();throw e}
  },name.endsWith('4b')?'primary':''))
 }
}
async function welcome(){
 if(busy||!ready)return;const r=await api('welcome',{confirmed:true});
 const lines=Object.entries(r.results).map(([k,ok])=>(ok?'طلبت فتح ':'تعذّر فتح ')+apps[k]);
 show(begin('روتين الترحيب'),{type:'local',text:[r.text,...lines].join('\n'),greeting:true});
}
function armed(){
 $('claps').textContent=clapStop?'إيقاف التصفيق':'إعداد التصفيق المزدوج';
 $('standby').textContent=clapStop?'CLAP ON':'STANDBY'
}
function mute(){clapStop?.();clapStop=null;armed()}
function routine(){
 let left=false;open('روتين الترحيب',()=>left=true);
 const name=field('الاسم الذي تفضّله','text',profile.name);name.input.maxLength=36;
 panel.append(el('p','صفّق مرتين بفاصل قصير عشان جارفيس يرحّب بيك ويفتح اختياراتك. تحليل الصوت محلي من غير حفظ التسجيل.'),name.label,el('h3','برامج وصفحات الترحيب'),el('p','اختار لحد ٦ عناصر. أي شخص قريب ممكن يفعّل الترحيب بالتصفيق.'));
 const selected=new Set(profile.routine),row=el('div',null,'row');panel.append(row);
 for(const [id,title] of Object.entries(apps)){
  const b=btn(title,()=>{
   if(selected.has(id))selected.delete(id);else if(selected.size<6)selected.add(id);else return info('الحد الأقصى ٦ عناصر.');
   b.setAttribute('aria-pressed',String(selected.has(id)));
  });b.setAttribute('aria-pressed',String(selected.has(id)));row.append(b);
 }
 const sensitivity=select('حساسية التصفيق',{low:'منخفضة للغرفة الصاخبة',normal:'متوسطة',high:'عالية للغرفة الهادئة'},profile.sensitivity);
 const device=select('الميكروفون',{'':'الافتراضي'},'');
 navigator.mediaDevices?.enumerateDevices().then(ds=>ds.filter(d=>d.kind==='audioinput'&&d.deviceId).forEach((d,i)=>device.input.add(new Option(d.label||'ميكروفون '+(i+1),d.deviceId)))).catch(()=>{});
 const save=async()=>{profile=await api('profile',{...profile,name:name.input.value,routine:[...selected],sensitivity:sensitivity.input.value});tick()};
 const arm=btn(clapStop?'إيقاف التصفيق':'حفظ وتفعيل التصفيق',async()=>{
  if(clapStop){mute();close();return}
  arm.disabled=true;
  try{
   await save();if(left)return;
   const stop=await listen(device.input.value,profile.sensitivity,()=>{if(!modal.open&&!mic&&!speaker.active)welcome().catch(fail)});
   if(left){stop();return}
   clapStop=stop;armed();close();info('التصفيق مفعّل لهذه الجلسة. صفّق مرتين لبدء الترحيب.');
  }catch{if(!left)info('تعذّر التفعيل. راجع الاسم وإذن الميكروفون.')}finally{arm.disabled=false}
 },'primary');
 panel.append(sensitivity.label,device.label,el('p','فعّل قراءة الردود في الإعدادات لسماع الترحيب بالصوت المدمج. يظل التصفيق مفعّلاً لهذه الجلسة فقط.'),arm,btn('حفظ فقط',async()=>{await save();close()}));
}
function dictate(){
 if(mic){mic.stop();return}
 confirmAction('الإملاء الصوتي','قد يستخدم متصفحك خدمة على الإنترنت للتعرّف على الكلام. راجع النص قبل الإرسال. تقدر كمان تستخدم Win + H داخل خانة الكتابة.','ابدأ الإملاء',()=>{
  const API=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!API)return info('استخدم Win + H داخل خانة الكتابة.');
  speaker.stop();mic=new API();mic.lang='ar-SA';mic.continuous=false;
  mic.onresult=e=>{query.value=e.results[0][0].transcript.replace(/^(?:(?:يا|hey)\s+)?(?:جار[فڤ]يس|jarvis)[\s،,:]*/i,'');query.focus();display()};
  mic.onerror=()=>info('تعذّر الإملاء. جرّب Win + H.');
  mic.onend=()=>{mic=null;$('mic').classList.remove('on')};
  try{mic.start();$('mic').classList.add('on')}catch{mic=null;info('الميكروفون مشغول.')}
 });
}
function editCommand(cmd){
 $('mode').value='device';query.value=cmd;display();query.focus();
}
$('computer').onclick=()=>control(ask,editCommand);
$('addRem').onclick=$('remind').onclick=()=>add('reminder');$('addNote').onclick=()=>add('note');
$('addLink').onclick=$('accounts').onclick=accounts;$('refresh').onclick=refresh;
$('brief').onclick=()=>ask('ملخص اليوم');$('mail').onclick=()=>ask('بريدي');
$('help').onclick=()=>{
 open('جرّب مع جارفيس');
 panel.append(el('p','اختر مثالاً وعدّله قبل الإرسال. الحسابات تحتاج تسجيل الدخول.'));
 for(const s of examples)panel.append(btn(s,()=>{close();query.value=s;$('mode').value='JARVIS';query.focus();display()}))
};
$('talk').onsubmit=e=>{e.preventDefault();void ask(query.value,$('mode').value)};
query.oninput=display;
$('mode').onchange=()=>{if($('mode').value==='Hermes'&&!agent){$('mode').value='JARVIS';settings()}display()};
$('stop').onclick=()=>{if(live){stopRequested=true;void poll()}else controller?.abort()};
$('reset').onclick=()=>{
 if(busy)return;conversation=[];chat.replaceChildren();chat.hidden=true;$('intro').hidden=false;query.value='';
 session=crypto.randomUUID().replaceAll('-','');sessionStorage.setItem('jarvis.chat',session);
 speaker.stop();display();query.focus()
};
$('engine').onclick=$('settings').onclick=$('hint').onclick=settings;
$('routine').onclick=routine;$('claps').onclick=()=>clapStop?mute():routine();$('welcome').onclick=()=>welcome().catch(fail);
$('mic').onclick=dictate;
const release=()=>{mute();mic?.abort();speaker.stop()};
window.addEventListener('pagehide',release);
$('quit').onclick=()=>confirmAction('إغلاق جارفيس','حيتوقف التنبيه بالتذكيرات والتنزيلات الجارية. أي مهمة نشطة في Hermes ممكن تواصل هناك.','إغلاق جارفيس',async()=>{
 await api('quit',{});release();document.body.replaceChildren(el('p','تم إغلاق جارفيس. تقدر تقفل النافذة.'));
 window.close();setTimeout(()=>location.replace('about:blank'),1500)
});
tick();paint($('orb'),()=>!!(clapStop||mic||speaker.active));
void init();setInterval(tick,2000);setInterval(()=>{if(ready)void refresh()},30000);
