import {project} from './route.mjs';
export const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const gamePage=p=>/^https:\/\/(www\.)?pokemongo\.com\/(?:[\w-]+\/)?map(?:[/?#]|$)/i.test(p.url());
export async function camera(browser){
  const p=browser?.contexts().flatMap(c=>c.pages()).find(gamePage);
  if(!p) throw Error('Open the game map and sign in first.');
  let f;
  for(const frame of p.frames()){
    if(!/^https:\/\/(www\.)?pokemongo\.com\//i.test(frame.url()))continue;
    if(await frame.locator('.gm-style').count()){f=frame;break}
  }
  if(!f) throw Error('Waiting for the game map. Finish login and search for your city.');
  const tab=f.locator('ion-button:has(ion-icon[icon*="pgo-pokestop"])').first();
  await tab.waitFor({state:"visible",timeout:5000});
  const selected=tab.locator('ion-icon[slot="end"][icon*="close"]');
  if(!await selected.count()){
    await tab.click({timeout:4000});
    await selected.waitFor({state:"attached",timeout:3500});
    await delay(550);
  }
  const ready=()=>f.evaluate(()=>!!window.__showcaseV2?.getDiv()?.isConnected);
  if(!await ready()){
    // Observe the next public Maps property read, then immediately restore the method.
    await f.evaluate(()=>{
      const proto=google.maps.Map.prototype,original=proto.get;
      function capture(...args){
        proto.get=original;
        window.__showcaseV2=this;
        return original.apply(this,args);
      }
      proto.get=capture;
      setTimeout(()=>{if(proto.get===capture)proto.get=original},3500);
      window.dispatchEvent(new Event('resize'));
    });
    for(const x of [200,210,220]){
      await f.locator('.gm-style').first().hover({position:{x,y:210},force:true,timeout:2000});
      await delay(180);
      if(await ready())break;
    }
    if(!await ready())throw Error('Move the pointer over the game map and retry.');
  }
  async function read(){
    if(!await selected.count())throw Error("PokéStops was deselected. Resume to enable it.");
    const v=await f.evaluate(()=>{
      const m=window.__showcaseV2;
      if(!m?.getDiv().isConnected)throw Error('Map was replaced. Reconnect and resume.');
      return {zoom:m.getZoom(),center:m.getCenter().toJSON(),bounds:m.getBounds().toJSON(),
        angled:!!(m.getTilt()||m.getHeading()),limited:/only a glimpse/i.test(document.body.innerText)};
    });
    if(v.angled)throw Error('Reset map rotation and tilt before scanning.');
    const {north,south,west,east}=v.bounds;
    v.w=(east-west+360)%360/360;
    v.h=project(south,0,0)[1]-project(north,0,0)[1];
    const scale=40075017*Math.cos(v.center.lat*Math.PI/180);
    v.label='Zoom '+v.zoom+' · '+Math.round(v.w*scale)+' × '+Math.round(v.h*scale)+' m'+(v.limited?' · limited results':'');
    return v;
  }
  async function move({lat,lng},zoom){
    await f.evaluate(v=>window.__showcaseV2.moveCamera(v),{center:{lat,lng},zoom});
    await delay(1800);
    let v;
    for(let i=0;i<6;i++){
      v=await read();
      const [x,vy]=project(v.center.lat,v.center.lng,lng);
      if(v.zoom===zoom&&!v.limited&&Math.abs(x)<=v.w*.04&&Math.abs(vy-project(lat,lng,lng)[1])<=v.h*.04)return v;
      await delay(400);
    }
    const [dx,y]=project(v.center.lat,v.center.lng,lng);
    if(v.zoom!==zoom||Math.abs(dx)>v.w*.04||Math.abs(y-project(lat,lng,lng)[1])>v.h*.04)
      throw Error('Game camera missed the target. Leave the game window open and resume.');
    return v;
  }
  return {read,move};
}


