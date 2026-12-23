import fs from 'node:fs';
import path from 'node:path';
import {s2} from 's2js';
import {makeCell} from './s2.js';
import {coverage} from './route.mjs';

// Durable evidence is keyed by level-14 token, independently of the active route.
export function scanHistory(progressFile){
  const file=path.join(path.dirname(progressFile),'scan-coverage.json');
  const rows=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{};
  const polygons=new Map();
  function remember(job){
    if(!job?.plan)return;
    const {covered}=coverage(job.plan,new Set(job.done));
    const responses=new Set(job.seen);
    const at=job.checkpointAt||fs.statSync(progressFile).mtime.toISOString();
    const run=job.startedAt||at;
    let changed=false;
    for(const token of covered){
      const prior=rows[token];
      const matched=responses.has(token);
      if(prior?.run===run && (!matched||prior.matched))continue;
      if(prior?.visitedAt>at)continue;
      rows[token]={run,visitedAt:prior?.run===run?prior.visitedAt:at,matched};
      changed=true;
    }
    if(changed){
      fs.writeFileSync(file+'.tmp',JSON.stringify(rows,null,2));
      fs.renameSync(file+'.tmp',file);
    }
  }
  function list(){
    return Object.entries(rows).map(([token,{visitedAt,matched}])=>{
      if(!polygons.has(token))polygons.set(token,makeCell(s2.cellid.fromToken(token)).corners);
      return {token,visitedAt,matched,corners:polygons.get(token)};
    });
  }
  return {remember,list};
}
