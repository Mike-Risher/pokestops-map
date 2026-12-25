import { createInference } from './inference.js';

const map = L.map('map', { zoomControl: true, preferCanvas: true }).setView([0, 0], 2);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const viewportGridLayer = L.featureGroup().addTo(map);
const layer = L.featureGroup().addTo(map);
const $ = selector => document.querySelector(selector);
let state = null;
// Live snapshots arrive while the user types. Preserve pending field edits until the
// server accepts the new search area.
const edited=new Set();
for(const id of ['radiusKm','latitude','longitude','address']) $('#'+id).oninput=()=>edited.add(id);
let centeredOnce = false;
let viewportGridStatus = 'Zoom in to show the level 14 grid.';
let gridRedrawTimer = null;
let gridRequestSequence = 0;
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

async function api(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function flashError(error) {
  $('#captureHint').textContent = error.message || String(error);
  $('#captureHint').classList.add('error');
}

async function chooseCenter(lat, lng, label) {
  try {
    const radiusMeters = Number($('#radiusKm').value) * 1000;
    state = await api('/api/center', { lat, lng, label, radiusMeters });
    $('#latitude').value = Number(lat).toFixed(6);
    $('#longitude').value = Number(lng).toFixed(6);
    edited.clear(); render(state, true);
  } catch (error) { flashError(error); }
}

$('#addressForm').addEventListener('submit', async event => {
  event.preventDefault();
  const address = $('#address').value.trim();
  if (!address) return;
  $('#captureHint').textContent = 'Looking up address…';
  try {
    const point = await api('/api/geocode', { address });
    await chooseCenter(point.lat, point.lng, point.label);
  } catch (error) { flashError(error); }
});

$('#coordForm').addEventListener('submit', event => {
  event.preventDefault();
  chooseCenter(Number($('#latitude').value), Number($('#longitude').value), `${Number($('#latitude').value).toFixed(6)}, ${Number($('#longitude').value).toFixed(6)}`);
});

$('#startCapture').addEventListener('click', async () => {
  $('#startCapture').disabled = true;
  $('#captureHint').textContent = 'Starting dedicated Chrome…';
  try { await api('/api/browser/start', {}); await refresh(); }
  catch (error) { flashError(error); }
  finally { $('#startCapture').disabled = Boolean(state?.capture?.connected); }
});

$('#fitAllStops').addEventListener('click', () => {
  if (!state?.stops?.length) return;
  const bounds = L.latLngBounds(state.stops.map(stop => [stop.lat, stop.lng]));
  if (bounds.getSouthWest().equals(bounds.getNorthEast())) map.setView(bounds.getCenter(), 17);
  else map.fitBounds(bounds.pad(0.12));
});

function fitGrid() {
  if (!state?.cells?.length) return;
  const bounds = L.latLngBounds(state.cells.flatMap(cell => cell.corners));
  map.fitBounds(bounds.pad(0.04));
  map.invalidateSize();
}

function render(stateValue, fit = false) {
  if (fit) selectedToken = null;
  state = stateValue;
  const capture = state.capture || {};
  const connected = Boolean(capture.connected);
  const badge = $('#connectionBadge');
  badge.className = `badge ${connected ? 'online' : 'offline'}`;
  badge.innerHTML = `<i></i>${connected ? 'Browser connected' : 'Browser not connected'}`;
  $('#startCapture').disabled = connected;
  $('#fitAllStops').disabled = !state.stops.length;
  $('#responseCount').textContent = capture.graphqlResponses || 0;
  $('#stopCount').textContent = visibleStops().length;
  if (state.center) {
    if (!edited.has("address")) $("#address").value=state.center.label;
    $('#centerLabel').textContent = `${state.center.label} · ${state.cells.length} intersecting level 14 cells`;
    if (!edited.has('latitude') && document.activeElement !== $('#latitude')) $('#latitude').value = Number(state.center.lat).toFixed(6);
    if (!edited.has('longitude') && document.activeElement !== $('#longitude')) $('#longitude').value = Number(state.center.lng).toFixed(6);
  } else $('#centerLabel').textContent = 'No center selected yet.';
  if (!edited.has('radiusKm') && document.activeElement !== $('#radiusKm')) $('#radiusKm').value = (Number(state.radiusMeters ?? 2000) / 1000).toString();
  $('#captureHint').textContent = connected
    ? (capture.lastResponseAt ? `Listening to the map. Last GraphQL response: ${new Date(capture.lastResponseAt).toLocaleTimeString()}. ` : 'Connected. Sign in if needed, then search for your city.')
    : (state.cells.length ? `${visibleStops().length} saved stop(s) restored in these cells. Open the dedicated map browser to add more.` : 'Open the game map to begin.');
  $('#captureHint').classList.remove('error');
  renderActivity(capture.messages || []);
  // Refresh the evidence sets before drawing markers and cards so both use the same
  // inference snapshot.
  renderScan(state.scan || {}); drawMap(fit);
  drawViewportGrid();
  renderCells();
}

function renderActivity(messages) {
  const activity = $('#activity');
  activity.replaceChildren();
  for (const item of messages.slice(-5).reverse()) {
    const div = document.createElement('div');
    div.className = `activity-item ${item.type || ''}`;
    div.textContent = `${new Date(item.at).toLocaleTimeString()} · ${item.text}`;
    activity.append(div);
  }
}

let previous=new Map();
$('#fitHistory').onclick=()=>{
  if(previous.size)map.fitBounds(L.latLngBounds([...previous.values()].flatMap(c=>c.corners)).pad(.06));
};
$('#fitTarget').onclick=fitGrid;
function drawMap(fit) {
  layer.clearLayers();
  const stopsByToken = groupStops();
  const targets=new Set(state.cells.map(c=>c.token));
  // Draw history outside the target too. A token shared by both layers gets only the
  // active polygon and its click handler.
  const older=[...previous.values()].filter(c=>!targets.has(c.token));
  for (const cell of [...older,...state.cells]) {
    const historical=previous.get(cell.token);
    const center = Boolean(cell.isCenter);
    const scanned=covered.has(cell.token);
    const count = stopsByToken.get(cell.token)?.length ?? 0;
    const stopLabel = `${count} PokéStop${count === 1 ? '' : 's'}`;
    const status=scanned?'Visited':partial.has(cell.token)?'Partial':historical?'Previously scanned':'Unvisited';
    const polygon = L.polygon(cell.corners, {
      color: center ? '#d39a0d' : !targets.has(cell.token) ? '#087f89' : '#7253c7',
      fillColor: covered.has(cell.token) ? '#04976f' : partial.has(cell.token) ? '#ef961a' : historical ? '#18a6b4' : '#9275df',
      weight: center ? 3 : 2,
      fillOpacity: historical || scanned || partial.has(cell.token) ? 0.38 : 0.15,
      dashArray: center ? null : '5 4',
    }).addTo(layer);
    polygon.bindTooltip(`${center ? 'Center · ' : ''}S2 ${cell.token} · level 14 · ${status} · ${stopLabel}`, { sticky: true });
    polygon.on('click', () => {
      map.fitBounds(polygon.getBounds().pad(0.25));
      revealCell(cell.token);
    });
  }
  if (state.center && state.radiusMeters) {
    L.circle([state.center.lat, state.center.lng], { radius: state.radiusMeters, color: '#d94646', weight: 2, dashArray: '7 6', fillColor: '#ef4444', fillOpacity: 0.025, interactive: false }).addTo(layer);
  }
  // Draw dense ordinary points first so they cannot obscure showcases.
  const priority=stop=>stop.showcase?2:canInfer(stop.cellToken,stopsByToken.get(stop.cellToken)?.length)?1:0;
  const ordered=[...state.stops].sort((a,b)=>priority(a)-priority(b));
  for (const stop of ordered) {
    const siblings = stopsByToken.get(stop.cellToken) || [];
    const inferred=priority(stop)===1;
    const special=stop.showcase||inferred;
    const marker = L.circleMarker([stop.lat, stop.lng], {
      radius: special ? 12 : 6,
      color: stop.showcase ? '#8b101d' : inferred ? '#805500' : '#fff', weight: special ? 3 : 2,
      fillColor: stop.showcase ? '#e32636' : inferred ? '#ffdf00' : '#2473c8', fillOpacity: 1,
    }).addTo(layer);
    marker.bindPopup(popupMarkup(stop, siblings.length));
    marker.bindTooltip(escapeHtml((stop.showcase?'Confirmed showcase · ':inferred?'Inferred showcase · ':'')+(stop.name || 'PokéStop')), { direction: 'top', offset: [0, -5] });
    marker.on('popupopen', event => bindPopupActions(event.popup, stop));
  }
  if (state.cells.length && (fit || !centeredOnce)) { fitGrid(); centeredOnce = true; }
}

function groupStops() {
  const grouped = new Map();
  for (const stop of state.stops) {
    if (!grouped.has(stop.cellToken)) grouped.set(stop.cellToken, []);
    grouped.get(stop.cellToken).push(stop);
  }
  return grouped;
}

function updateMapHint() {
  const area = state?.cells?.length
    ? `${state.cells.length} cells intersect the ${(state.radiusMeters / 1000).toFixed(1)} km radius; saved stops in those cells are shown.`
    : 'Choose a center to define a search radius.';
  $('#mapHint').textContent = `${area} ${viewportGridStatus}`;
}

async function drawViewportGrid() {
  viewportGridLayer.clearLayers();
  const bounds = map.getBounds();
  // Pans can overlap in-flight requests. Ignore an older grid if a newer request has
  // already started.
  const sequence = ++gridRequestSequence;
  let result;
  try {
    result = await api('/api/viewport-grid', { bounds: { south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast() } });
  } catch (error) {
    viewportGridStatus = 'Grid could not be calculated; check that the local server is running.';
    updateMapHint();
    return;
  }
  if (sequence !== gridRequestSequence) return;
  if (result.tooMany) {
    viewportGridStatus = result.estimatedCells === Infinity
      ? 'Zoom in to show the level 14 grid.'
      : `Zoom in to show the level 14 grid (about ${result.estimatedCells.toLocaleString()} cells would be visible).`;
    updateMapHint();
    return;
  }
  const activeTokens = new Set((state?.cells || []).map(cell => cell.token));
  for (const cell of result.cells) {
    if (activeTokens.has(cell.token)||previous.has(cell.token)) continue;
    L.polygon(cell.corners, { color: '#40566d', weight: 0.7, opacity: 0.48, fill: false, interactive: false }).addTo(viewportGridLayer);
  }
  viewportGridStatus = `Level 14 grid shown across the map view (${result.cells.length} cells).`;
  updateMapHint();
}

function scheduleGridRedraw() {
  clearTimeout(gridRedrawTimer);
  gridRedrawTimer = setTimeout(drawViewportGrid, 120);
}

function visibleStops() {
  const tokens = new Set((state?.cells || []).map(cell => cell.token));
  return (state?.stops || []).filter(stop => tokens.has(stop.cellToken));
}

function popupMarkup(stop, cellCount) {
  const name = stop.name || '';
  const inferred=canInfer(stop.cellToken,cellCount);
  const cellStatus = stop.showcase ? 'Confirmed showcase' : inferred ? 'Inferred showcase · only saved stop in this cell' : !previous.has(stop.cellToken) && !covered.has(stop.cellToken) ? 'Cell not fully scanned' : !hasResponseEvidence(stop.cellToken) ? 'No matching scan response' : 'Candidate · select if confirmed';
  return `<div class="popup"><div class="popup-title">${escapeHtml(name || 'PokéStop name not captured')}</div><small>${escapeHtml(stop.cellToken)} · ${stop.lat.toFixed(6)}, ${stop.lng.toFixed(6)}</small><small>${escapeHtml(cellStatus)}</small><label for="stop-name-${escapeHtml(stop.id)}">Name</label><input id="stop-name-${escapeHtml(stop.id)}" data-stop-name value="${escapeHtml(name)}" placeholder="Enter name if known"><button class="button secondary" data-save-name>Save name</button>${!inferred ? `<button class="button primary" data-confirm-showcase>${stop.showcase ? 'Confirmed showcase ✓' : 'Mark as confirmed showcase'}</button>` : `<button class="button secondary" data-confirm-showcase>${stop.showcase ? 'Confirmed showcase ✓' : 'Confirm inferred showcase'}</button>`}</div>`;
}

function bindPopupActions(popup, stop) {
  const root = popup.getElement();
  if (!root) return;
  const nameField = root.querySelector('[data-stop-name]');
  root.querySelector('[data-save-name]')?.addEventListener('click', async () => {
    try { render(await api('/api/stop-name', { id: stop.id, name: nameField.value })); }
    catch (error) { flashError(error); }
  });
  root.querySelector('[data-confirm-showcase]')?.addEventListener('click', async () => {
    try { render(await api('/api/showcase', { id: stop.id, selected: true })); }
    catch (error) { flashError(error); }
  });
}

let selectedToken = null;

function revealCell(token) {
  selectedToken = token;
  renderCells();
  const card = $('#cellList [aria-current="true"]');
  if (!card) return;

  const sidebar = $('.sidebar');
  if (getComputedStyle(sidebar).overflowY === 'visible') {
    // On narrow screens the page scrolls instead of the sidebar.
    card.scrollIntoView({ block: 'center' });
    return;
  }
  // Both rectangles use viewport coordinates. Subtract their tops to get a relative
  // scroll distance without moving the map.
  const offset = card.getBoundingClientRect().top - sidebar.getBoundingClientRect().top;
  sidebar.scrollBy({ top: offset - Math.max(12, (sidebar.clientHeight - card.offsetHeight) / 2) });
}

function renderCells() {
  const container = $('#cellList');
  container.replaceChildren();
  // Temporarily show a clicked history cell in the sidebar without adding it to the
  // active scan or export.
  const historical = state.cells.some(c => c.token === selectedToken)
    ? null : previous.get(selectedToken);
  const cells = historical ? [historical, ...state.cells] : state.cells;
  if (!cells.length) { container.innerHTML = '<div class="empty-state">Set a center to find cells intersecting the search circle.</div>'; return; }
  const grouped = groupStops();
  for (const cell of cells) {
    const stops = grouped.get(cell.token) || [];
    const selected = stops.find(stop => stop.showcase);
    const card = document.createElement('article');
    if (cell.token === selectedToken) card.setAttribute('aria-current', 'true');
    card.className = `cell-card ${cell.isCenter ? 'center-cell' : 'neighbor-cell'}`;
    const status = selected ? '<span class="cell-status confirmed">Confirmed showcase marked</span>' : canInfer(cell.token,stops.length) ? '<span class="cell-status inferred">Inferred candidate · only one captured stop</span>' : stops.length === 1 ? '<span class="cell-status">Insufficient scan evidence</span>' : stops.length > 1 ? '<span class="cell-status">Choose among candidates</span>' : '<span class="cell-status">No saved stops</span>';
    const distance = cell.centerDistanceMeters == null ? '' : ` · cell center ${cell.centerDistanceMeters} m away`;
    card.innerHTML = `<div class="cell-title"><strong>${cell === historical ? 'Previously scanned' : cell.isCenter ? 'Center cell' : 'Included cell'}</strong><span class="cell-token">${escapeHtml(cell.token)}</span></div><div class="cell-stats">${stops.length} saved stop${stops.length === 1 ? '' : 's'}${distance}</div>${status}<div class="cell-stops"></div>`;
    const list = card.querySelector('.cell-stops');
    const visitedAt = previous.get(cell.token)?.visitedAt;
    if (visitedAt) {
      const visit = document.createElement('div');
      visit.className = 'cell-stats';
      visit.textContent = 'Last full visit · ' + new Date(visitedAt).toLocaleString();
      card.insertBefore(visit, card.querySelector('.cell-status'));
    }
    for (const stop of stops) {
      const row = document.createElement('div');
      row.className = 'stop-row';
      row.innerHTML = `<span class="stop-name ${stop.name ? '' : 'empty-name'}">${escapeHtml(stop.name || 'Name not captured')}</span><span>${stop.showcase ? '🔴' : canInfer(cell.token,stops.length)?'🟡':''}</span>`;
      row.title = `${stop.lat.toFixed(6)}, ${stop.lng.toFixed(6)}`;
      row.addEventListener('click', () => {
        map.setView([stop.lat, stop.lng], Math.max(map.getZoom(), 17));
        layer.eachLayer(item => { if (item.getLatLng && item.getLatLng().lat === stop.lat && item.getLatLng().lng === stop.lng) item.openPopup(); });
      });
      list.append(row);
    }
    card.addEventListener('click', event => { if (event.target.closest('.stop-row')) return; map.fitBounds(L.latLngBounds(cell.corners).pad(0.25)); });
    container.append(card);
  }
}

async function refresh() {
  try { render(await api('/api/state')); }
  catch (error) { flashError(error); }
}

refresh();
const events = new EventSource('/api/events');
events.addEventListener('state', event => {
  try { render(JSON.parse(event.data)); } catch { /* ignore malformed event */ }
});
map.on('moveend zoomend', scheduleGridRedraw);

let covered=new Set(), partial=new Set(), cellsWithResponseEvidence=new Set();
let canInfer, hasResponseEvidence;
function renderScan(s){
  previous=new Map((s.history||[]).map(c=>[c.token,c]));
  $('#fitHistory').disabled=!previous.size;
  $('#fitTarget').disabled=!state.cells.length;
  $('#historyCount').textContent=previous.size+' cells scanned overall · '+state.cells.filter(c=>previous.has(c.token)).length+' in this target';
  cellsWithResponseEvidence=new Set(s.cellsWithResponseEvidence);covered=new Set(s.covered);partial=new Set(s.partial);
  ({ canInfer, hasResponseEvidence } = createInference({ covered, cellsWithResponseEvidence, previous }));
  const active=s.running, ready=state.capture.connected && state.cells.length;
  $('#startCapture').textContent=state.capture.connected?'Game connected':'Open game map';
  $('#topProgress').textContent=s.total?s.done+' / '+s.total+' views · '+covered.size+' / '+state.cells.length+' cells':'';
  $('#zoomInfo').textContent=s.diagnostics || 'Zoom will be measured in the game window.';
  $('#summary').textContent=(s.done||0)+' / '+(s.total||0)+' views · '+covered.size+' / '+state.cells.length+' cells visited this run';
  if(s.total && s.done===s.total){
    const populated=new Set(state.stops.map(stop=>stop.cellToken));
    $('#summary').textContent+=' · '+state.cells.filter(c=>!populated.has(c.token)).length+' empty';
  }
  $('#lastIssue').textContent=s.interruption?'Last interruption · '+s.interruption:'';
  $('#progress').max=s.total||1;
  $('#progress').value=s.done||0;
  const reason=!state.cells.length?'Choose a center and radius first.':!state.capture.connected?'Select Open game map in step 1 to connect or reconnect Chrome.':active?'Wait for the current operation to finish.':'';
  $('#scan').title=reason;
  $('#scanStatus').textContent=!state.capture.connected||!state.cells.length?reason:s.note||'Ready to scan.';
  $('#calibrate').disabled=!ready||active;
  $('#scan').disabled=!ready||active;
  $('#scan').textContent=s.resumable?'Resume':'Auto Scan';
  $('#pause').disabled=!active;
  $('#stop').disabled=!active&&!s.total;
  for(const id of ['addressForm','coordForm'])for(const el of $('#'+id).elements)el.disabled=active;
  $('#radiusKm').disabled=active;
}
for(const id of ['scan','pause','stop','calibrate'])$('#'+id).onclick=async()=>{
  try{
    // Submit pending coordinates and the action together so the scan cannot start against
    // the previous center.
    if((id==='scan'||id==='calibrate')&&edited.size){
      const point=edited.has('address') ? await api('/api/geocode',{address:$('#address').value.trim()})
        : (edited.has('latitude')||edited.has('longitude')) ? {lat:Number($('#latitude').value),lng:Number($('#longitude').value)}
        : state.center;
      const next=await api('/api/center',{...point,radiusMeters:Number($('#radiusKm').value)*1000,action:id});
      edited.clear(); render(next,true); return;
    }
    await api('/api/scan',{action:id});await refresh()}catch(e){flashError(e)}
};


