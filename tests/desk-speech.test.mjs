import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeech,localVoice,phrases,summary} from '../src/ultron/desk_ui/speech.js';

function fixture(){
 const played=[],phases=[],errors=[];
 const synth=new EventTarget();
 const voice={lang:'ar-SA',localService:true};
 synth.getVoices=()=>[voice];
 synth.speak=u=>{played.push(u);u.onstart();queueMicrotask(()=>u.onend?.())};
 synth.cancel=()=>{};
 const env={speechSynthesis:synth,SpeechSynthesisUtterance:class{constructor(text){this.text=text}}};
 const build=request=>createSpeech({env,request,change:s=>phases.push(s),report:msg=>errors.push(msg)});
 return {build,played,phases,errors,voice,env,synth};
}

test('waits for a delayed local Arabic voice and skips remote voices',async()=>{
 const {synth,voice}=fixture();
 synth.getVoices=()=>[{lang:'ar-SA',localService:false},{lang:'en-US',localService:true}];
 const result=localVoice(synth,new AbortController().signal);
 synth.getVoices=()=>[{lang:'ar-SA',localService:false},voice];
 synth.dispatchEvent(new Event('voiceschanged'));
 assert.equal(await result,voice);
});
test('cancel while the voice list is loading',async()=>{
 const {synth}=fixture(),controller=new AbortController();
 synth.getVoices=()=>[];
 const result=localVoice(synth,controller.signal);
 controller.abort();
 assert.equal(await result,null);
});
test('reading is bounded, excludes URLs, e-mail and code, and respects word boundaries',()=>{
 const text='مرحباً بك. ' + 'هذه تجربة صوتية طويلة. '.repeat(120);
 const list=phrases(text);
 assert.ok(list.length>3&&list.every(t=>t.length<=142)&&list.join(' ').length<=1500);
 assert.deepEqual(phrases('سلام https://example.org/abc a@b.co '+'```secret```'),['سلام']);
 assert.deepEqual(phrases('## **'),[]);
});
test('briefing uses counts instead of reading private text',()=>{
 const brief={sections:[{status:'ok',items:[{title:'private',detail:'secret'}]},{status:'ok',total:3}]};
 assert.equal(summary(brief),'لديك 4 من العناصر. التفاصيل على الشاشة.');
 assert.ok(!summary({sections:[{status:'offline'}]}).includes('undefined'));
});
test('without WebAudio, speech uses the selected local voice, ends and releases',async()=>{
 const {build,phases,errors,played,voice}=fixture();
 const player=build();
 await player.say('مرحبا');
 assert.equal(played[0].voice,voice);
 assert.deepEqual(errors,[]);
 assert.deepEqual(phases,['loading','native','idle']);
 assert.equal(player.active,false);
});
test('explicit local authorization rejections cannot be bypassed by the fallback',async()=>{
 const {env,build,played,errors}=fixture();
 env.AudioContext=class{state='running'};
 const player=build(async()=>{throw Object.assign(Error(),{status:422})});
 await player.say('نص');
 assert.equal(played.length,0);assert.equal(errors.length,1);
});
test('aborted audio cannot start late, interrupt, or cancel a new answer',async()=>{
 const {env,build,played,errors}=fixture();
 env.AudioContext=class{state='running'};
 let release;
 const player=build(async t=>{
   if(t==='أول')await new Promise(r=>{release=r});
   throw Object.assign(Error(),{status:503});
 });
 const old=player.say('أول');
 await new Promise(resolve=>setImmediate(resolve));
 await player.say('جديد');
 release();await old;
 assert.deepEqual(played.map(u=>u.text),['جديد']);
 assert.deepEqual(errors,[]);
});
test('native output failure is visible and playback unlocks',async()=>{
 const {build,synth,errors}=fixture();
 synth.speak=u=>u.onerror();
 const player=build();await player.say('تجربة');
 assert.equal(player.active,false);
 assert.equal(errors.length,1);
});
test('a failed decoder switches to the local voice, never to a network service',async()=>{
 const {env,build,played,errors}=fixture();
 env.AudioContext=class{state='running';decodeAudioData(){throw Error('bad wave')}};
 const player=build(async()=>new ArrayBuffer(1));
 await player.say('سلام');
 assert.equal(played.length,1);assert.equal(errors.length,0);
});
test('stopping a playing source disconnects it and discards prefetched speech', async()=>{
 const {env,build,phases,errors}=fixture();
 let stopped=0,disconnected=0,started=0,calls=0;
 env.AudioContext=class{
  state='running';
  decodeAudioData(){return {duration:1,length:24}}
  createBufferSource(){
    return {start(){started++},stop(){stopped++},disconnect(){disconnected++},connect(){}};
  }
 };
 const player=build(async()=>{calls++;return new ArrayBuffer(4)});
 const playing=player.say('صوت مرتفع. '.repeat(40));
 await new Promise(resolve=>setImmediate(resolve));
 player.stop();await playing;
 assert.deepEqual([calls,started,stopped,disconnected],[2,1,1,1]);
 assert.deepEqual(phases,['loading','speaking','idle']);
 assert.deepEqual(errors,[]);
});
