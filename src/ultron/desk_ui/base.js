import {icons} from './icons.js';
export const $=id=>document.getElementById(id);
export function el(tag,text,cls){
 const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;
}
export function icon(name){
 const n=el('span',null,'icon');n.innerHTML=icons[name];return n;
}
document.querySelectorAll('[data-i]').forEach(n=>n.prepend(icon(n.dataset.i)));
export function btn(label,fn,cls){
 const n=el('button',label,cls);n.type='button';n.onclick=()=>Promise.resolve(fn()).catch(fail);return n;
}
export function field(caption,type='text',value=''){
 const label=el('label',caption);const input=el('input');input.type=type;input.value=value;input.autocomplete='off';input.dir='auto';input.setAttribute('aria-label',caption);label.append(input);return {label,input};
}
export function select(caption,options,value){
 const label=el('label',caption);const input=el('select');input.setAttribute('aria-label',caption);
 Object.entries(options).forEach(([k,v])=>input.add(new Option(v,k)));input.value=value;label.append(input);return {label,input};
}
export const panel=$('body'),modal=$('modal');
let onClose,timeout;
export function open(title,callback){
 if(onClose)onClose();
 onClose=callback;
 $('modalName').textContent=title;$('notice').hidden=true;$('toast').hidden=true;panel.replaceChildren();
 if(!modal.open)modal.showModal();modal.scrollTop=0;return panel;
}
export function close(){
 if(onClose)onClose();onClose=null;
 modal.close();panel.replaceChildren();$('notice').hidden=true;
}
$('close').onclick=close;
modal.oncancel=e=>{e.preventDefault();close()};
export function info(text,error=false){
 const n=$(modal.open?'notice':'toast');n.hidden=false;n.textContent=text;n.classList.toggle('error',error);
 if(modal.open)modal.scrollTop=0;else{clearTimeout(timeout);timeout=setTimeout(()=>n.hidden=true,6500)}
}
export function fail(e){info(e?.message||'تعذر تنفيذ الطلب.',true)}
const access=new URLSearchParams(location.hash.slice(1)).get('access');
if(access){sessionStorage.setItem('jarvis.window',access);history.replaceState(null,'','/desk')}
export async function api(path,body,options={}){
 const headers={'X-Ultron-Desk':sessionStorage.getItem('jarvis.window')||'','X-Ultron-Owner':sessionStorage.getItem('jarvis.owner')||''};
 if(body!==undefined)headers['Content-Type']='application/json';
 let r;
 try{
  r=await fetch('/v1/ultron/'+(path.startsWith('accounts')?'':'desk/')+path,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),headers,cache:'no-store',redirect:'error',signal:options.signal});
 }catch(e){if(e.name==='AbortError')throw e;throw Error('تعذّر الاتصال. أعد فتح جارفيس.')}
 if(!r.ok){
  const d=await r.json().catch(()=>({}));const err=Error(typeof d.detail==='string'?d.detail:'تعذّر إكمال العملية. راجع الاتصال والصلاحيات.');err.status=r.status;throw err;
 }
 if(options.audio)return r.arrayBuffer();
 if(!r.headers.get('content-type')?.includes('ndjson'))return r.json();
 const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
 let answer='',pending='',complete=false;
 try{
  for(;;){
   const {value,done}=await reader.read();if(done)break;
   const lines=(pending+value).split('\n');pending=lines.pop();
   for(const line of lines){
    if(!line)continue;
    const frame=JSON.parse(line);
    if(frame.error)throw Error(frame.error);
    if(frame.text){answer=frame.text;options.onText?.(answer)}
    if(frame.done)complete=true;
   }
  }
 }finally{reader.releaseLock()}
 if(!complete||!answer)throw Error('توقّف رد النموذج قبل اكتماله.');
 return {type:'model',text:answer};
}
export const services={google:'Google',github:'GitHub',whatsapp:'WhatsApp',telegram:'Telegram',slack:'Slack',discord:'Discord',notion:'Notion',outlook:'Outlook',dropbox:'Dropbox',spotify:'Spotify',obsidian:'Obsidian'};
export const titles={...services,inbox:'البريد غير المقروء',calendar:'مواعيد اليوم',drive:'آخر ملفات Drive',github:'إشعارات GitHub',outlook:'البريد غير المقروء في Outlook',slack:'قنوات Slack',telegram:'بوت Telegram',discord:'بوت Discord',notion:'صفحات Notion',obsidian:'ملفات الخزنة',whatsapp:'جلسة واتساب',spotify:'آخر ما استمعت إليه',dropbox:'ملفات Dropbox'};
export const statuses={ok:'نجحت القراءة',disconnected:'الحساب غير مربوط',reauth:'راجع صلاحيات الحساب وأعد الربط',unavailable:'تعذّر التحديث الآن'};
