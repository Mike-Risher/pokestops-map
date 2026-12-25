import {scanHistory} from './history.mjs';
import fs from 'node:fs';
import {s2} from 's2js';
import {camera,delay} from './camera.mjs';
import {route,coverage} from './route.mjs';

export function scanner(getBrowser,state,notify,file,connect=camera){
  let job=null,running=false,cancel='',note='',diagnostics='',last=0,blocked=false;
  const history=scanHistory(file);
  const errorFile=file+'.error';
  let interruption=fs.existsSync(errorFile)?fs.readFileSync(errorFile,'utf8'):'';
  const seen=new Set(),samples=new Map();
  // Only resume a route for the same center and radius. A label change alone does not
  // affect the route.
  const key=()=>JSON.stringify([state.center?.lat,state.center?.lng,state.radiusMeters]);
  if(fs.existsSync(file)){
    const saved=JSON.parse(fs.readFileSync(file,'utf8'));
    // Replay the checkpoint in case the process exited between saving progress and
    // updating the separate history file.
    history.remember(saved);
    if(saved.plan && !saved.startedAt)saved.startedAt=fs.statSync(file).mtime.toISOString();
    if(saved.key===key()){job=saved;note='Restored scan progress.'}
  }
  function save(){
    if(job)job.checkpointAt=new Date().toISOString();
    fs.writeFileSync(file+'.tmp',JSON.stringify(job||{}));
    fs.renameSync(file+'.tmp',file);
    history.remember(job);
  }
  function status(){
    const plan=job?.plan||[],done=new Set(job?.done);
    const evidence=new Set(job?.seen);
    const geo=coverage(plan,done);
    const covered=geo.covered;
    // The game can return rows beyond the target. Restrict inference evidence to cells
    // whose planned visits are complete.
    const cellsWithResponseEvidence = covered.filter(token => evidence.has(token));
    return {history:history.list(),running,note,interruption,diagnostics,done:done.size,total:plan.length,
      cellsWithResponseEvidence,covered,partial:geo.partial,
      resumable:!!job&&!job.finished};
  }
  function update(msg){note=msg;notify()}
  function record(request,payload,stops){
    if(!running||payload.errors?.length)return;
    const input=request.postDataJSON()?.variables?.realityChannelMapObjectsByS2CellsInput;
    const rows=payload.data?.realityChannelMapObjectsByS2Cells?.mapObjectsByS2CellsAndTypes;
    if(!input||!Array.isArray(rows))return;
    const level=input.s2CellLevel;
    if(![14,15].includes(level))return;
    // Limit matching to the PokéStop cells requested by this particular GraphQL operation.
    const ids=new Set(input.sourcesByS2Cells.filter(c=>c.sources.some(s=>s.dropTypes?.includes('PGO_POKESTOP'))).map(c=>c.s2CellId));
    if(!ids.size)return;
    const sample=samples.get(level)||{ids:new Set(),stops:new Map()};
    for(const row of rows){
      if(!Array.isArray(row.mapObjectsByType))continue;
      const id=BigInt(row.s2CellId);
      if(s2.cellid.level(id)<level)continue;
      // Responses can contain finer cells than the request. Compare their ancestors at the
      // requested level using exact 64-bit IDs.
      const parent=s2.cellid.parent(id,level);
      if(!ids.has(String(parent)))continue;
      sample.ids.add(String(parent));
      // Level 15 samples are for zoom calibration. Only level 14 requests contribute to the
      // scan evidence set.
      if(level===14)seen.add(s2.cellid.toToken(parent));
    }
    for(const stop of stops)sample.stops.set(stop.id,stop);
    samples.set(level,sample);last=Date.now();
  }
  async function visit(cam,point,z){
    if(blocked)throw Error('The game declined a request. Check the game window before resuming.');
    const v=await cam.move(point,z);
    diagnostics=v.label;
    if(v.limited)throw Error('The game is showing limited results. Check zoom before resuming.');
    const start=Date.now();
    // Allow a burst of map responses to finish. A quiet interval alone cannot prove that a
    // cell returned data.
    while(Date.now()-last<850&&Date.now()-start<6000)await delay(200);
    if(blocked)throw Error('Game request declined. Check the game window before resuming.');
    return v;
  }
  async function run(action){
    const cam=await connect(getBrowser());
    const target=state.center;
    if(action==='locate'){
      if(!target){diagnostics=(await cam.read()).label;return update('PokéStops selected. Choose a city, address or coordinates.')}
      diagnostics=(await cam.move(target,16)).label;
      return update('PokéStops selected. Game map centered.');
    }
    samples.clear();seen.clear();
    if(action==='calibrate'){
      update('Checking the same area at zooms 17 and 16…');
      await visit(cam,target,17);
      if(cancel)return;
      await visit(cam,target,16);
      const wide=samples.get(14),fine=samples.get(15);
      if(!wide||!fine)return update('Insufficient fresh data to compare zooms. Try again in a populated area.');
      // Zoom 17 covers a smaller area. Compare only detailed stops within cells that also
      // returned rows at zoom 16.
      const common=[...fine.stops.values()].filter(s=>wide.ids.has(String(s2.cellid.parent(s2.cellid.fromLatLng(s2.LatLng.fromDegrees(s.lat,s.lng)),14))));
      const missing=common.filter(s=>!wide.stops.has(s.id)).length;
      if(!common.length)return update('No stops in the shared sample. Check a busier location.');
      return update('Zoom 16 matched '+(common.length-missing)+' of '+common.length+' stops from zoom 17 in the shared area.'+(missing?' Review the missing stops before scanning.':''));
    }
    // Resume at the next unvisited view. Only explicit calibration changes to zoom 17.
    if(!job||job.finished){
      const view=await visit(cam,target,16);
      job={startedAt:new Date().toISOString(),key:key(),w:view.w,h:view.h,plan:route(state.cells,target,view.w,view.h),done:[],seen:[],retried:[]};
      save();
    }
    job.retried??=[];
    job.seen.forEach(t=>seen.add(t));
    // View indices refer to the saved plan. Rebuilding it after a resize could make the
    // same index point somewhere else.
    const done=new Set(job.done);
    function checkpoint(){
      job.done=[...done];job.seen=[...seen];save();notify();
    }
    async function position(v){
      const view=await visit(cam,v,16);
      // A smaller viewport could leave gaps between the original centers. Stop before
      // recording that view as complete.
      if(view.w<job.w*.91||view.h<job.h*.91)
        throw Error('Map shrank. Restore its size and resume, or stop and start a new scan.');
    }
    for(const [i,v] of job.plan.entries()){
      if(cancel)return;
      if(done.has(i))continue;
      update('Scanning view '+(i+1)+' of '+job.plan.length+' at zoom 16…');
      await position(v);
      done.add(i);
      checkpoint();
    }
    // Retry each missing cell once, including across restarts. A missing row can be a
    // cache hit or a genuinely empty area.
    const missing=state.cells.filter(c=>!seen.has(c.token)&&!job.retried.includes(c.token));
    for(const [i,cell] of missing.entries()){
      if(cancel)return;
      if(seen.has(cell.token))continue;
      update('Checking missing responses '+(i+1)+' / '+missing.length+' · cell '+cell.token);
      const [lat,lng]=cell.center;
      await position({lat,lng});
      job.retried.push(cell.token);
      checkpoint();
    }
    if(cancel)return;
    job.finished=true;
    checkpoint();
    const {covered,cellsWithResponseEvidence}=status();
    const count=covered.length-cellsWithResponseEvidence.length;
    const result=count?'All views visited. Cells without returned rows after one retry: '+count+'.':'All target cells have response evidence.';
    try{await cam.move(target,16)}catch(e){return update(result+' Could not recenter. '+e.message)}
    update(result);
  }
  function command(action){
    // Cancellation is cooperative. An in-flight move can finish before the loop checks the
    // flag. Only Stop discards the route.
    if(action==='pause'||action==='stop'){
      cancel=action;
      if(!running&&action==='stop'){job=null;save();update('Stopped. Captured stops retained.')}
      return;
    }
    if(running)throw Error('A scan is already running.');
    if(!['locate','scan','calibrate'].includes(action))throw Error('Unknown scan action.');
    if(action!=='locate'&&!state.cells.length)throw Error('Choose a center first.');
    running=true;cancel='';blocked=false;update('Connecting to the game map…');
    run(action).catch(e=>{
      note=e.message;
      interruption=new Date().toISOString()+' · '+action+' · '+(job?.done.length||0)+' views · '+note;
      fs.writeFileSync(errorFile,interruption);
    }).finally(()=>{
      running=false;
      if(cancel==='stop'){job=null;save();note='Stopped. Captured stops retained.'}
      if(cancel==='pause')note='Paused. Resume to continue.';
      notify();
    });
  }
  return {command,status,record,deny(){blocked=true},reset(){
    if(running)throw Error('Pause before changing the center.');
    if(job){job=null;save()}note='';diagnostics='';
  }};
}
