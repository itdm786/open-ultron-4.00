import {$,el,btn,open,api,panel,select,field,info,fail,services,titles,statuses} from './base.js';
const hints={google:'البريد والتقويم وDrive',github:'إشعارات المستودعات',telegram:'رمز البوت',whatsapp:'مسح رمز QR',slack:'رمز التطبيق',discord:'رمز البوت',notion:'تكامل خاص',outlook:'كلمة مرور تطبيق',dropbox:'تسجيل الدخول',spotify:'تسجيل الدخول',obsidian:'مجلد محلي'};
const setup={
 google:['Google Cloud','https://console.cloud.google.com/apis/credentials','فعّل Gmail وCalendar وDrive وPeople وTasks. أضف بريدك لمستخدمي الاختبار عند الحاجة، ثم أنشئ OAuth client من نوع Desktop app ونزّل ملف JSON.'],
 github:['تطبيق GitHub OAuth','https://github.com/settings/applications/new','استخدم http://127.0.0.1 لعنوان الرجوع وفعّل Enable Device Flow. المطلوب هو Client ID فقط.'],
 spotify:['Spotify Developer','https://developer.spotify.com/dashboard','أنشئ تطبيقاً وسجّل عنوان الرجوع http://127.0.0.1:8888/callback'],
 dropbox:['Dropbox Apps','https://www.dropbox.com/developers/apps','أضف عنوان الرجوع http://127.0.0.1:8789/callback واسمح بقراءة الملفات.'],
 telegram:['BotFather','https://t.me/BotFather','استخدم رمز البوت. هذا الربط يعرض هوية البوت ولا يقرأ رسائلك الشخصية.'],
 discord:['Discord Developer','https://discord.com/developers/applications','من صفحة Bot انسخ رمز البوت للتحقق من هويته.'],
 notion:['Notion','https://www.notion.so/my-integrations','انسخ رمز التكامل وشارك معه الصفحات التي تريد عرضها.'],
 slack:['Slack API','https://api.slack.com/apps','امنح التطبيق صلاحية عرض القنوات channels:read ثم أدخل رمزه.'],
 outlook:['أمان Microsoft','https://account.microsoft.com/security','استخدم كلمة مرور تطبيق منفصلة فقط. قد يرفض مزوّدك IMAP بكلمة مرور تطبيق.']
};
const permissions={read:'قراءة فقط',ask:'اسألني قبل الكتابة',write:'السماح بالكتابة'};
let catalog=[],serial=0;
function update(list){
 catalog=list;const connected=list.filter(s=>s.connected);$('linksCount').textContent=connected.length;
 $('links').replaceChildren(...connected.map(s=>btn(services[s.id],()=>details(s.id))));
 if(!connected.length)$('links').append(el('p','اربط Google أو GitHub، وبعدها جرّب «ملخص اليوم».'));
}
export async function sync(){update((await api('accounts')).services)}
export function accounts(){
 open('ربط الحسابات');
 panel.append(el('p','اختر خدمة للربط. البداية بالقراءة فقط. ملخص اليوم يقرأ من Google وGitHub. لبقية الخدمات اكتب اسم الخدمة بعد الربط.'));
 const grid=el('div',null,'grid');panel.append(grid);
 for(const [id,label] of Object.entries(services)){
  const item=catalog.find(s=>s.id===id);if(!item)continue;
  const b=btn('',()=>details(id));b.setAttribute('aria-label',label);
  const title=el('strong',label);title.dir='ltr';
  b.append(title,el('small',item.connected?'تم حفظ الربط':hints[id]));grid.append(b);
 }
 if(!catalog.length)panel.append(btn('تحديث الحسابات',async()=>{await sync();accounts()}));
}
function detailError(e){
 const msg=e.message||'';
 if(msg.includes('حماية بيانات الربط'))return msg;
 if(/expired|timed out|timeout/i.test(msg))return 'انتهت مهلة تسجيل الدخول. ابدأ من جديد.';
 if(/cancel|denied/i.test(msg))return 'أُلغي تسجيل الدخول أو رُفضت الموافقة.';
 if(/already in use|10048/i.test(msg))return 'هناك تسجيل دخول آخر يعمل. أغلقه ثم أعد المحاولة.';
 if(/permission|scope|oauth|client id/i.test(msg))return 'راجع بيانات تطبيقك وصلاحياته وعنوان الرجوع، ثم أعد المحاولة.';
 if(/IMAP|outlook/i.test(msg))return 'رفض Outlook تسجيل الدخول. قد لا يدعم حسابك كلمات مرور التطبيقات.';
 if(/WhatsApp|QR|node/i.test(msg))return 'تعذّر بدء جلسة واتساب. تحقق من الإنترنت أو شغّل فحص جارفيس.';
 return 'تعذّر الربط. تأكد من صحة البيانات وصلاحية الحساب واتصالك بالإنترنت.';
}
export function details(id){
 const s=catalog.find(s=>s.id===id);if(!s)return accounts();
 let pending='',cancelled=false;
 const cancel=()=>{
   cancelled=true;
   if(pending)void api('accounts/'+id+'/cancel',{pending_id:pending}).catch(()=>{});
 };
 const current=++serial;
 open(services[id],cancel);
 const active=()=>current===serial&&!cancelled;
 panel.append(btn('الرجوع لكل الحسابات',accounts));
 const permission=select('صلاحية جارفيس',permissions,s.connected?s.permission:'read');
 if(s.connected){
  panel.append(el('p','تم حفظ الربط · '+(s.account||services[id])));
  const results=el('div',null,'stack');
  const verify=btn('اختبر الاتصال',async()=>{
   verify.disabled=true;results.replaceChildren(el('p','جارٍ فحص الصلاحيات…'));
   try{
    const checks=await api('check',{service:id});
    results.replaceChildren(...Object.entries(checks).map(([k,v])=>el('p',titles[k]+' · '+(k==='whatsapp'&&v!=='ok'?'الجلسة غير نشطة. راجع الأجهزة المرتبطة بهاتفك.':statuses[v]))));
   }finally{verify.disabled=false}
  },'primary');
  panel.append(verify,results,permission.label,el('p','الصلاحية داخل جارفيس لا تغيّر تفويض الموقع. خدمات العرض هنا للقراءة. لتغيير التفويض افصل الحساب ثم أعد الربط.'));
  permission.input.onchange=async()=>{
    try{update((await api('accounts/permission',{service_id:id,permission:permission.input.value})).services);if(active())info('حفظت الصلاحية.')}
    catch(e){permission.input.value=s.permission;fail(e)}
  };
  panel.append(btn('فصل الحساب',async()=>{
    if(!confirm('فصل الحساب وحذف بيانات ربطه المحلية؟'))return;
    update((await api('accounts/disconnect',{service_id:id})).services);if(active())details(id);
  }));
  return;
 }
 const form=el('form',null,'form');panel.append(form);
 const fields={};let changeApp=false;
 function add(key,label,type='text',required=true){
  const f=field(label,type);fields[key]=f.input;f.input.required=required;f.input.dir='ltr';form.append(f.label);return f.input;
 }
 function instructions(){
  const [name,url,tip]=setup[id];const a=el('a',name);a.href=url;a.target='_blank';a.rel='noreferrer';
  form.append(a,el('p',tip));
 }
 function credentials(){
  changeApp=true;instructions();
  if(id==='google'){
   const f=add('file','استيراد ملف Google JSON','file',false);f.accept='.json,application/json';
   f.onchange=async()=>{
    const file=f.files[0];f.value='';
    fields.client_id.value='';fields.client_secret.value='';
    try{
     if(!file||file.size>65536)throw Error();
     const obj=JSON.parse(await file.text()).installed;
     if(!obj||typeof obj.client_id!=='string'||!obj.client_id.endsWith('.apps.googleusercontent.com')||typeof obj.client_secret!=='string'||!obj.client_secret.trim())throw Error();
     fields.client_id.value=obj.client_id;fields.client_secret.value=obj.client_secret;info('تم استيراد الملف. أكمل تسجيل الدخول.');
    }catch{info('اختر ملف JSON لتطبيق Desktop app من Google.',true)}
   };
   form.append(el('p','يمكنك أيضاً إدخال بيانات التطبيق يدوياً.'));
  }
  add('client_id','Client ID');if(id!=='github')add('client_secret','Client Secret','password');
 }
 if(['google','github','dropbox','spotify'].includes(id)){
  if(s.setup_needed)credentials();
  else if(!s.one_press){
   const edit=btn('تغيير بيانات التطبيق',()=>{
    edit.remove();const n=form.children.length;credentials();
    const nodes=Array.from(form.children).slice(n);form.prepend(...nodes);
   });form.append(edit);
  }
  form.append(el('p','وافق من متصفحك ثم ارجع لجارفيس. إذا لم ترغب في الربط اختر إلغاء في صفحة الخدمة.'));
 }else if(id==='whatsapp'){
  form.append(el('p','من هاتفك افتح واتساب ثم الأجهزة المرتبطة ثم ربط جهاز. امسح الرمز المعروض هنا فقط. يستخدم الربط مكتبة Baileys غير الرسمية ويعرض حالة الجلسة الحالية.'));
 }else if(id==='obsidian'){
  form.append(el('p','استخدم مسار مجلد الخزنة. يعرض جارفيس أسماء الملفات الأخيرة ولا يغيّر ملاحظاتك.'));
  add('vault_path','مسار الخزنة');
 }else{
  instructions();
  if(id==='outlook'){add('email','البريد الإلكتروني','email');add('app_password','كلمة مرور التطبيق','password')}
  else add(id==='telegram'?'bot_token':'token',hints[id],'password');
 }
 const submit=el('button',id==='whatsapp'?'اعرض رمز QR':id==='obsidian'?'ربط الخزنة':'ربط '+services[id],'primary');
 submit.type='submit';form.append(permission.label,submit);
 const out=el('div',null,'stack');panel.append(out);
 form.onsubmit=async e=>{
  e.preventDefault();if(submit.disabled)return;
  submit.disabled=true;
  const data={permission:permission.input.value};
  for(const [key,f] of Object.entries(fields)){
   if(key!=='file')data[key]=f.value.trim();
   if(f.type==='password')f.value='';
  }
  out.replaceChildren(el('p','جارٍ التحقق…'));
  try{
   if(changeApp){
    update((await api('accounts/client-credentials',{service_id:id,client_id:data.client_id,client_secret:data.client_secret||''})).services);
    delete data.client_id;delete data.client_secret;
    if(!active())return;
   }
   let res;
   if(['github','whatsapp'].includes(id)){
    const start=await api('accounts/'+id+'/start',data);
    pending=start.pending_id;
    if(!active()){cancel();return}
    const abort=btn('إلغاء المحاولة',()=>{cancel();accounts()});
    if(id==='github'){
      const a=el('a','فتح صفحة الموافقة في GitHub');a.href='https://github.com/login/device';a.target='_blank';a.rel='noreferrer';
      out.replaceChildren(a,el('code',start.user_code),abort);
      res=await api('accounts/github/complete',{pending_id:pending});
    }else{
      const img=el('img');img.alt='رمز ربط واتساب';out.replaceChildren(img,abort);
      let status=start;
      for(;;){
       if(!active())return;
       if(status.services){res=status;break}
       if(['expired','error'].includes(status.state))throw Error(status.state);
       if(status.qr_data_url?.startsWith('data:image/png;base64,'))img.src=status.qr_data_url;
       await new Promise(resolve=>setTimeout(resolve,1500));if(!active())return;
       status=await api('accounts/whatsapp/status',{pending_id:pending});
      }
    }
    pending='';
   }else if(id==='google'){
     res=await api('accounts/connect',{service_id:'google',permission:data.permission});
   }else res=await api('accounts/'+id+'/connect',data);
   update(res.services);if(active()){details(id);info('تم حفظ الربط. اختبر القراءة الآن.')}
  }catch(e){
   if(active()){cancel();details(id);info(detailError(e),true)}
  }
 };
}
