import {el,btn,field,open,close,api,info,panel,fail} from './base.js';

const examples=[
 ['ملفاتك','ابحث عن ملف تقرير','افتح ملف التقرير.pdf','اعمل مجلد التقارير في سطح المكتب','اكتب ملف مهامي في المستندات محتواه مراجعة الطلبات','انسخ ملف التقرير.pdf إلى التنزيلات','انقل ملف التقرير.pdf إلى المستندات'],
 ['النوافذ والبرامج','افتح إكسل','افتح كروم','كبر نافذة إكسل','صغر كروم','انتقل إلى وورد','أغلق نافذة المفكرة'],
 ['أكثر من خطوة','افتح البريد ثم افتح التنزيلات ثم افتح الحاسبة','خلي الصوت ٣٠ ثم افتح يوتيوب','افتح نسق ثم افتح إكسل'],
 ['بحث الويب','ابحث في جوجل عن حالة الطقس في الرياض','ابحث في يوتيوب عن تعليم Excel']
];

export function control(ask,edit,tab='تحكم'){
 open('جهازي');
 const tabs=el('div',null,'pc-tabs');panel.append(tabs);
 for(const name of ['تحكم','برامجي','اختصاراتي','فحص']) {
  const b=btn(name,()=>control(ask,edit,name));b.setAttribute('aria-pressed',String(name===tab));tabs.append(b);
 }
 const root=el('div',null,'pc-panel');panel.append(root);
 const issue=(q,mode='JARVIS',name)=>{close();void ask(q,mode,name)};
 const showFail=e=>{if(root.isConnected)fail(e)};
 if(tab==='برامجي'){void applications(root,issue,false).catch(showFail);return}
 if(tab==='اختصاراتي'){void shortcuts(root,issue,()=>control(ask,edit,tab)).catch(showFail);return}
 if(tab==='فحص'){void checks(root).catch(showFail);return}
 function block(title,items){
  const grid=el('div',null,'pc-grid');
  for(const [name,cmd] of items)grid.append(btn(name,()=>issue(cmd||name)));
  root.append(el('h3',title),grid);
 }
 block('ويندوز',[['حالة الجهاز'],['النوافذ المفتوحة'],['أداة القص','لقطة شاشة'],['سطح المكتب','افتح سطح المكتب'],['التنزيلات','افتح التنزيلات'],['المستندات','افتح المستندات']]);
 const audio=el('div',null,'pc-audio');
 const level=field('تحديد مستوى الصوت','range','35');
 level.input.min='0';level.input.max='100';level.input.dir='ltr';
 const set=btn('',()=>issue('خلي الصوت '+level.input.value),'primary');
 level.input.oninput=()=>set.textContent='ضبط '+level.input.value+'%';level.input.oninput();
 audio.append(level.label,set);root.append(audio);
 block('الصوت والوسائط',[['رفع ١٠','ارفع الصوت'],['خفض ١٠','خفض الصوت'],['مستوى الصوت'],['اكتم الصوت'],['إلغاء الكتم','فك الكتم'],['تشغيل / إيقاف','شغل او اوقف'],['السابق'],['التالي'],['إعدادات الصوت','افتح إعدادات الصوت']]);
 block('الإعدادات',[['البلوتوث','افتح البلوتوث'],['واي فاي','افتح الواي فاي'],['الشاشة','افتح إعدادات الشاشة']]);
 const more=el('details');more.append(el('summary','أمثلة قابلة للتعديل'));
 for(const [title,...cmds] of examples){
  more.append(el('h3',title));
  for(const cmd of cmds)more.append(btn(cmd,()=>{close();edit(cmd)},'pc-example'))
 }
 root.append(more);
 block('القفل والطاقة · بعد تأكيدك',[['قفل الشاشة'],['إعادة التشغيل'],['إيقاف التشغيل']]);
 root.append(el('p','اكتب الأوامر مباشرة أو استخدم الإملاء وراجع النص. اختَر «جهازي» بجانب خانة الرسالة لمعاينة كل طلب قبل التنفيذ.'));
}

async function applications(root,issue,force){
 root.replaceChildren(el('p','جارٍ قراءة قائمة ابدأ من ويندوز…'));
 const data=await api('pc/apps'+(force?'?refresh=true':''));
 if(!root.isConnected)return;
 const input=field('ابحث في '+data.apps.length+' برنامجاً','search');
 const list=el('div',null,'pc-list');
 const update=()=>{
  const key=input.input.value.trim().toLocaleLowerCase();
  const apps=data.apps.filter(n=>n.toLocaleLowerCase().includes(key));
  list.replaceChildren(...apps.slice(0,90).map(name=>{
   const launch=btn(name,()=>issue('فتح '+name,'installed',name));
   launch.dir='auto';return launch;
  }));
  if(!apps.length)list.append(el('p','ما في نتيجة مطابقة. جرّب جزءاً آخر من الاسم.'));
  if(apps.length>90)list.append(el('p','اكتب جزءاً من الاسم لتضييق البحث.'));
 };
 input.input.oninput=update;
 root.replaceChildren(input.label,btn('تحديث القائمة',()=>applications(root,issue,true)),list);
 update();input.input.focus();
}

async function shortcuts(root,issue,again){
 const name=field('اسم الاختصار','text');name.input.placeholder='دوامي';name.input.maxLength=36;
 const commands=field('أوامر تفصل بينها كلمة «ثم»');
 commands.input.placeholder='افتح البريد ثم افتح التنزيلات ثم افتح الحاسبة';commands.input.maxLength=500;
 const save=btn('حفظ الاختصار',async()=>{
  save.disabled=true;
  try{await api('pc/shortcuts',{name:name.input.value,commands:commands.input.value});if(root.isConnected){again();info('اتحفظ. اكتب «اختصار '+name.input.value+'» لتجربته.')}}finally{save.disabled=false}
 },'primary');
 root.append(name.label,commands.label,btn('استخدم مثال الدوام',()=>{name.input.value='دوامي';commands.input.value=commands.input.placeholder}),save,
  el('p','احفظ حتى ٥ خطوات للبرامج والمجلدات والصوت والإعدادات. راجع الخطوات قبل كل تشغيل. ما في تشغيل تلقائي في الخلفية.'),el('hr'));
 const data=await api('pc/shortcuts');
 for(const [title,value] of Object.entries(data.shortcuts)){
  const row=el('div',null,'pc-card'),buttons=el('div',null,'row');
  buttons.append(btn('مراجعة وتشغيل',()=>issue('اختصار '+title)),btn('حذف الاختصار',async()=>{
   if(!confirm('حذف اختصار «'+title+'»؟'))return;
   await api('pc/shortcuts',{name:title,remove:true});if(root.isConnected)again();
  }));
  row.append(el('strong',title),el('p',value),buttons);root.append(row)
 }
}

async function checks(root){
 root.replaceChildren(el('p','جاري اختبار قراءة حالة ويندوز والصوت وقائمة البرامج…'));
 const data=await api('pc/check');
 const labels={system:'المعالج والذاكرة',desktop:'سطح المكتب',downloads:'التنزيلات',windows:'النوافذ',audio:'مخرج الصوت',apps:'قائمة ابدأ'};
 root.replaceChildren(el('p',data.windows?'فحص للقراءة فقط. يختبر جارفيس الوصول على جهازك من غير تغيير أي إعداد.':'افتح الحزمة على ويندوز لتجربة التحكم الكامل.'));
 for(const [key,value,ok] of data.checks){
   const row=el('div',null,'pc-check');
   row.append(el('strong',labels[key]),el('span',ok?('متاح'+(value?' · '+value:'')):'غير متاح',ok?'pc-ok':'pc-error'));root.append(row)
 }
 root.append(btn('أعد الفحص',()=>checks(root)));
}

export async function renderPC(out,data,scroll,openApps,announce=()=>{}){
 out.textContent=data.text;
 if(data.failed)out.classList.add('error');
 if(data.metrics){
   const grid=el('div',null,'pc-metrics');
   for(const [label,value] of data.metrics){
     const item=el('div');item.append(el('small',label),el('bdi',value));grid.append(item)
   }
   out.append(grid)
 }
 if(data.apps)out.append(btn('البحث في البرامج',openApps));
 if(!data.choices){
   const details=data.metrics?.map(([name,value])=>name+' '+value).join('. ');
   announce(details?data.text+'. '+details:data.text);
   scroll();return
 }
 const box=el('div',null,'pc-plans');out.parentElement.append(box);
 let used=false;
 const cancel=async()=>{
  if(used)return;
  used=true;box.remove();out.textContent='ألغيت الطلب قبل التنفيذ.';
  await api('pc/cancel',{token:data.token});announce(out.textContent);
 };
 const run=async(index,phrase)=>{
   if(used)return;used=true;
   const steps=data.choices[index].steps;
   box.replaceChildren();out.textContent='جارٍ التنفيذ…';
   try{
    const r=await api('pc/execute',{token:data.token,choice:index,confirmed:true,phrase});
    out.textContent=r.skipped?'وقف التنفيذ عند أول مشكلة.':r.results.every(v=>v.ok)?'نتيجة الطلب':'تعذّر إكمال الطلب';
    r.results.forEach((result,i)=>{
      const item=el('div',null,'pc-card');
      item.append(el('small',steps[i]),el('div',result.text,result.ok?'pc-ok':'pc-error'));box.append(item);
    });
    if(r.skipped)box.append(el('p','خطوات لم تنفذ · '+r.skipped));
    const level=r.results.findLast(v=>v.ok&&v.text?.startsWith('مستوى الصوت '));
    if(!level||!(/مكتوم| 0%/.test(level.text))){
      announce(r.skipped||r.results.some(v=>!v.ok)?out.textContent:level?.text||'تم تنفيذ الطلب.');
    }
   }catch(e){out.textContent=e.message+' راجع الجهاز قبل إعادة الطلب.';out.classList.add('error');announce('تعذّر تأكيد التنفيذ. راجع الجهاز قبل إعادة الطلب.')}
   scroll();
 };
 if(data.quick){await run(0,'');return}
 announce('راجع الطلب على الشاشة قبل التنفيذ.');
 data.choices.forEach((choice,index)=>{
   const card=el('div',null,'pc-card');
   choice.steps.forEach((title,i)=>card.append(el('div',(choice.steps.length>1?(i+1)+' · ':'')+title,'pc-title')));
   const challenge=field('اكتب «'+choice.phrase+'» للتأكيد');
   const submit=btn(choice.phrase?'تأكيد أمر الطاقة':choice.steps.length>1?'تنفيذ الخطوات':'تنفيذ',()=>run(index,challenge.input.value),choice.phrase?'pc-power':'pc-run');
   if(choice.phrase){
     submit.disabled=true;challenge.input.autocomplete='off';
     challenge.input.oninput=()=>submit.disabled=challenge.input.value!==choice.phrase;
     card.append(challenge.label);
   }
   card.append(submit);box.append(card);
 });
 box.prepend(btn('إلغاء الطلب',cancel));
 box.append(el('small','ينتهي الطلب بعد دقيقتين. يمكنك اختيار نتيجة واحدة فقط.'));
 scroll();
 box.parentElement.scrollIntoView({block:'nearest'});
}
