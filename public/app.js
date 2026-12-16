const map = L.map('map', { zoomControl: true, preferCanvas: true }).setView([45.52, -122.67], 13);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

const viewportGridLayer = L.featureGroup().addTo(map);
const layer = L.featureGroup().addTo(map);
const $ = selector => document.querySelector(selector);
let state = null;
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
    render(state, true);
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
  finally { $('#startCapture').disabled = !state?.cells?.length || Boolean(state?.capture?.connected); }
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
  state = stateValue;
  const capture = state.capture || {};
  const connected = Boolean(capture.connected);
  const badge = $('#connectionBadge');
  badge.className = `badge ${connected ? 'online' : 'offline'}`;
  badge.innerHTML = `<i></i>${connected ? 'Browser connected' : 'Browser not connected'}`;
  $('#startCapture').disabled = !state.cells.length || connected;
  $('#fitAllStops').disabled = !state.stops.length;
  $('#responseCount').textContent = capture.graphqlResponses || 0;
  $('#stopCount').textContent = visibleStops().length;
  if (state.center) {
    $('#centerLabel').textContent = `${state.center.label} · ${state.cells.length} intersecting level 14 cells`;
    if (document.activeElement !== $('#latitude')) $('#latitude').value = Number(state.center.lat).toFixed(6);
    if (document.activeElement !== $('#longitude')) $('#longitude').value = Number(state.center.lng).toFixed(6);
  } else $('#centerLabel').textContent = 'No center selected yet.';
  if (document.activeElement !== $('#radiusKm')) $('#radiusKm').value = (Number(state.radiusMeters || 2000) / 1000).toString();
  $('#captureHint').textContent = connected
    ? (capture.lastResponseAt ? `Listening to the map. Last GraphQL response: ${new Date(capture.lastResponseAt).toLocaleTimeString()}. Pan across all included cells; saved stops will remain available when you change areas.` : 'Connected. Sign in if needed, then pan the game map across the outlined search area.')
    : (state.cells.length ? `${visibleStops().length} saved stop(s) restored in these cells. Open the dedicated map browser to add more.` : 'Choose a center before opening the map.');
  $('#captureHint').classList.remove('error');
  renderActivity(capture.messages || []);
  drawMap(fit);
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

function drawMap(fit) {
  layer.clearLayers();
  const stopsByToken = groupStops();
  for (const cell of state.cells) {
    const center = Boolean(cell.isCenter);
    const polygon = L.polygon(cell.corners, {
      color: center ? '#d39a0d' : '#7253c7',
      fillColor: center ? '#f2c34d' : '#9275df',
      weight: center ? 3 : 2,
      fillOpacity: 0.15,
      dashArray: center ? null : '5 4',
    }).addTo(layer);
    polygon.bindTooltip(`${center ? 'Center · ' : ''}S2 ${cell.token} · level 14`, { sticky: true });
    polygon.on('click', () => map.fitBounds(polygon.getBounds().pad(0.25)));
  }
  if (state.center && state.radiusMeters) {
    L.circle([state.center.lat, state.center.lng], { radius: state.radiusMeters, color: '#d94646', weight: 2, dashArray: '7 6', fillColor: '#ef4444', fillOpacity: 0.025, interactive: false }).addTo(layer);
  }
  for (const stop of state.stops) {
    const siblings = stopsByToken.get(stop.cellToken) || [];
    if (stop.showcase) L.circleMarker([stop.lat, stop.lng], { radius: 15, color: '#a80f1d', weight: 2, fillColor: '#ef4444', fillOpacity: 0.20, interactive: false }).addTo(layer);
    const marker = L.circleMarker([stop.lat, stop.lng], {
      radius: stop.showcase ? 10 : 6,
      color: stop.showcase ? '#8b101d' : '#fff', weight: stop.showcase ? 3 : 2,
      fillColor: stop.showcase ? '#e32636' : '#2473c8', fillOpacity: 1,
    }).addTo(layer);
    marker.bindPopup(popupMarkup(stop, siblings.length));
    marker.bindTooltip(escapeHtml(stop.name || 'PokéStop · name not captured'), { direction: 'top', offset: [0, -5] });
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
    if (activeTokens.has(cell.token)) continue;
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
  const cellStatus = stop.showcase ? 'Confirmed showcase' : cellCount === 1 ? 'Inferred showcase · only stop in this cell' : 'Candidate · select if confirmed';
  return `<div class="popup"><div class="popup-title">${escapeHtml(name || 'PokéStop name not captured')}</div><small>${escapeHtml(stop.cellToken)} · ${stop.lat.toFixed(6)}, ${stop.lng.toFixed(6)}</small><small>${escapeHtml(cellStatus)}</small><label for="stop-name-${escapeHtml(stop.id)}">Name</label><input id="stop-name-${escapeHtml(stop.id)}" data-stop-name value="${escapeHtml(name)}" placeholder="Enter name if known"><button class="button secondary" data-save-name>Save name</button>${cellCount > 1 ? `<button class="button primary" data-confirm-showcase>${stop.showcase ? 'Confirmed showcase ✓' : 'Mark as confirmed showcase'}</button>` : `<button class="button secondary" data-confirm-showcase>${stop.showcase ? 'Confirmed showcase ✓' : 'Confirm inferred showcase'}</button>`}</div>`;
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

function renderCells() {
  const container = $('#cellList');
  container.replaceChildren();
  if (!state.cells.length) { container.innerHTML = '<div class="empty-state">Set a center to find cells intersecting the search circle.</div>'; return; }
  const grouped = groupStops();
  for (const cell of state.cells) {
    const stops = grouped.get(cell.token) || [];
    const selected = stops.find(stop => stop.showcase);
    const card = document.createElement('article');
    card.className = `cell-card ${cell.isCenter ? 'center-cell' : 'neighbor-cell'}`;
    const status = selected ? '<span class="cell-status confirmed">Confirmed showcase marked</span>' : stops.length === 1 ? '<span class="cell-status inferred">Inferred candidate · only one captured stop</span>' : stops.length > 1 ? '<span class="cell-status">Choose among candidates</span>' : '<span class="cell-status">No saved stop data in this cell</span>';
    const distance = cell.centerDistanceMeters == null ? '' : ` · cell center ${cell.centerDistanceMeters} m away`;
    card.innerHTML = `<div class="cell-title"><strong>${cell.isCenter ? 'Center cell' : 'Included cell'}</strong><span class="cell-token">${escapeHtml(cell.token)}</span></div><div class="cell-stats">${stops.length} saved stop${stops.length === 1 ? '' : 's'}${distance}</div>${status}<div class="cell-stops"></div>`;
    const list = card.querySelector('.cell-stops');
    for (const stop of stops) {
      const row = document.createElement('div');
      row.className = 'stop-row';
      row.innerHTML = `<span class="stop-name ${stop.name ? '' : 'empty-name'}">${escapeHtml(stop.name || 'Name not captured')}</span><span>${stop.showcase ? '★' : ''}</span>`;
      row.title = `${stop.lat.toFixed(6)}, ${stop.lng.toFixed(6)}`;
      row.addEventListener('click', () => {
        map.setView([stop.lat, stop.lng], Math.max(map.getZoom(), 17));
        layer.eachLayer(item => { if (item.getLatLng && item.getLatLng().lat === stop.lat && item.getLatLng().lng === stop.lng) item.openPopup(); });
      });
      list.append(row);
    }
    card.addEventListener('click', event => { if (event.target.closest('.stop-row')) return; const polygon = state.cells.find(item => item.token === cell.token); if (polygon) map.fitBounds(L.latLngBounds(polygon.corners).pad(0.25)); });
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
