import { createInference } from './public/inference.js';
import {strict as assert} from 'node:assert';
import {route,coverage,project} from './route.mjs';
import {cellsTouchingCircle} from './s2.js';
for(const [lat,lng,r] of [[45,-122,0],[45,-122,2000],[10,179.9999,3000],[65,10,10000]]){
 const cells=cellsTouchingCircle(lat,lng,r);
 const w=0.00004,h=0.000023;
 const plan=route(cells,{lat,lng},w,h);
 const byToken=new Map();
 plan.forEach(v=>v.tokens.forEach(t=>{
   if(!byToken.has(t))byToken.set(t,[]);
   byToken.get(t).push(project(v.lat,v.lng,lng));
 }));
 for(const cell of cells){
   const pts=cell.corners.map(([a,b])=>project(a,b,lng));
   const sample=(i,axis)=>{const vals=pts.map(p=>p[axis]);return Math.min(...vals)+(Math.max(...vals)-Math.min(...vals))*i/10};
   for(let i=0;i<=10;i++)for(let j=0;j<=10;j++){
     const x=sample(i,0),y=sample(j,1);
     assert(byToken.get(cell.token).some(([u,v])=>Math.abs(u-x)<w*.36&&Math.abs(v-y)<h*.36));
   }
 }
 const all=new Set(plan.keys());
 assert.equal(coverage(plan,all).covered.length,cells.length);
 all.delete(0);
 assert.equal(coverage(plan,all).covered.length,cells.length-plan[0].tokens.length);
 console.log(r,'meters',cells.length,'cells',plan.length,'views OK');
}

import {scanner} from './scanner.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'showcase-test-'));
const file=path.join(dir,'job');
const center={lat:40,lng:-74};
const state={center:null,radiusMeters:1000,cells:[]};
let moves=0;
const connect=async()=>({
  read:async()=>({label:'ready'}),
  move:async(p,z)=>{
    assert.equal(z,16);
    if(++moves===3)throw Error('simulated camera interruption');
    return {w:.00005,h:.00005,label:'16'};
  }
});
const create=()=>scanner(()=>null,state,()=>{},file,connect);
async function start(s,action){
  s.command(action);
  for(let i=0;i<100&&s.status().running;i++)await new Promise(r=>setTimeout(r,5));
  assert(!s.status().running);
  return s.status();
}
let s=create();
await start(s,'locate');
assert.equal(moves,0);
state.center=center;
state.cells=cellsTouchingCircle(center.lat,center.lng,state.radiusMeters);
const paused=await start(s,'scan');
assert.equal(paused.done,1);
assert(paused.resumable);
s=create();
assert(s.status().interruption.includes('simulated camera interruption'));
const final=await start(s,'scan');
assert.equal(final.done,final.total);
assert.deepEqual(final.cellsWithResponseEvidence,[]);
assert.equal(final.covered.length,state.cells.length);
assert(!final.resumable);
assert.equal(moves,3+final.total-1+state.cells.length+1);
assert.equal(final.history.length,state.cells.length);
assert(final.history.every(c=>!c.matched));
s.command('stop');
assert.equal(s.status().total,0);
s.reset();
state.center={lat:43,lng:-71};
state.cells=cellsTouchingCircle(43,-71,0);
s=create();
assert.deepEqual(s.status().history,final.history);
assert.equal(s.status().covered.length,0);
await start(s,'scan');
assert.equal(s.status().history.length,final.history.length+state.cells.length);
assert.equal(create().status().history.length,s.status().history.length);
console.log('History across stop, reset, new center and restart OK');
fs.unlinkSync(path.join(dir,'scan-coverage.json'));
fs.unlinkSync(file);fs.unlinkSync(file+'.error');fs.rmdirSync(dir);
console.log('No default location, interruption, restart, bounded retry and fixed zoom OK');

 // All combinations of current coverage, response, history and stop count.
{
  const token = 'test-cell';
  let cases = 0;
  for (const visited of [false, true]) {
    for (const response of [false, true]) {
      for (const history of [undefined, false, true]) {
        const { canInfer } = createInference({
          covered: new Set(visited ? [token] : []),
          cellsWithResponseEvidence: new Set(response ? [token] : []),
          previous: new Map(history === undefined ? [] : [[token, { matched: history }]])
        });
        const expected = visited ? response : history === true;
        for (const count of [0, 1, 2]) {
          assert.equal(canInfer(token, count), count === 1 && expected,
            JSON.stringify({ visited, response, history, count }));
          cases++;
        }
        assert.equal(canInfer('unscanned-neighbor', 1), false);
      }
    }
  }
  assert.equal(cases, 36);
  console.log('36 inference cases and neighboring-cell isolation OK');
}
