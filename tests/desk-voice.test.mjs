import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DoubleClap} from '../src/ultron/desk_ui/voice.js';

function triggers(pulses, peak=.45, rms=.08, threshold=.1) {
  const detector=new DoubleClap(threshold);
  const hits=[];
  for(let t=0;t<=9000;t+=10) {
    const high=pulses.some(([start,end])=>t>=start && t<=end);
    if(detector.sample(t,high ? peak : .009,high ? rms : .004))hits.push(t);
  }
  return hits;
}

test('two separated pairs fire once each, including a cooldown after the first pair',()=>{
  assert.deepEqual(triggers([[200,230],[470,480],[700,710],[940,950],[7100,7120],[7420,7430]]),[520,7470]);
});
test('a lone clap and claps too far apart do not trigger',()=>{
  assert.deepEqual(triggers([[400,420]]),[]);
  assert.deepEqual(triggers([[400,420],[1490,1510]]),[]);
});
test('a short echo and continuous noise do not trigger',()=>{
  assert.deepEqual(triggers([[200,220],[300,320]]),[]);
  assert.deepEqual(triggers([[200,590],[780,1120]]),[]);
});
test('rejects tones with a low peak to RMS ratio',()=>{
  assert.deepEqual(triggers([[200,220],[510,530]],.18,.15),[]);
});
test('sensitivity adjusts the minimum peak',()=>{
  const pair=[[200,220],[510,530]];
  assert.deepEqual(triggers(pair,.082,.022,.1),[]);
  assert.deepEqual(triggers(pair,.082,.022,.055),[570]);
});
