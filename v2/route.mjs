// Normalized Web Mercator. Longitudes wrap around the search center.
export function project(lat,lng,origin) {
  if (Math.abs(lat)>85) throw Error('Scan area outside supported map latitudes.');
  // Measure x relative to the search longitude so adjacent points across the date line
  // stay close. Positive y points south.
  return [((lng-origin+540)%360-180)/360, -Math.asinh(Math.tan(lat*Math.PI/180))/(2*Math.PI)];
}
export function point(x,y,origin) {
  return {lat:Math.atan(Math.sinh(-2*Math.PI*y))*180/Math.PI,lng:((origin+x*360+540)%360)-180};
}
export function route(cells,center,w,h) {
  if (![w,h].every(n=>Number.isFinite(n)&&n>0&&n<0.5)) throw Error('Invalid map dimensions.');
  // Reserve outer 15% on every side for map edges and positioning error.
  const dx=w*.7,dy=h*.7, rows=new Map();
  const [,cy]=project(center.lat,center.lng,center.lng);
  let count=0;
  for (const cell of cells) {
    const pts=cell.corners.map(([lat,lng])=>project(lat,lng,center.lng));
    // Round to the nearest view center. Fill the entire range between corner indices so
    // large cells also get interior views.
    const xs=pts.map(([x])=>Math.round(x/dx)), ys=pts.map(([,y])=>Math.round((y-cy)/dy));
    for(let j=Math.min(...ys);j<=Math.max(...ys);j++){
      if(!rows.has(j)) rows.set(j,new Map());
      const row=rows.get(j);
      for(let i=Math.min(...xs);i<=Math.max(...xs);i++){
        // Neighboring cells can share a camera position. Store one move and keep all the
        // tokens that depend on it.
        if(!row.has(i)){
          if(++count>10000) throw Error('Over 10,000 views. Enlarge the map or reduce the radius.');
          row.set(i,{...point(i*dx,cy+j*dy,center.lng),tokens:[]});
        }
        row.get(i).tokens.push(cell.token);
      }
    }
  }
  // Reverse alternate rows so the next row starts near the previous endpoint.
  return [...rows.keys()].sort((a,b)=>a-b).flatMap((j,k)=>{
    const row=rows.get(j);
    return [...row.keys()].sort((a,b)=>k%2?b-a:a-b).map(i=>row.get(i));
  });
}
// A cell can span several views. One pending view keeps it out of covered, even if an
// earlier view returned stops.
export function coverage(plan,done) {
  const total=new Set(),pending=new Set(),partial=new Set();
  plan.forEach((v,i)=>v.tokens.forEach(t=>{total.add(t);(done.has(i)?partial:pending).add(t)}));
  return {covered:[...total].filter(t=>!pending.has(t)),partial:[...partial].filter(t=>pending.has(t))};
}
