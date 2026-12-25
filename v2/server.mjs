import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { cellsForBounds, cellsTouchingCircle, tokenFor } from './s2.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SHOWCASE_PORT || 4174);
const CDP_PORT = Number(process.env.SHOWCASE_CDP_PORT || 9231);
const DATA_FILE = path.join(__dirname, 'showcase-data.json');
const PROFILE_DIR = path.join(__dirname, 'game-profile');
const MAX_BODY = 1_000_000;

import {scanner} from './scanner.mjs';
import {gamePage} from './camera.mjs';
let state = loadState();
const scan=scanner(()=>browser,state,()=>broadcast('state'),path.join(__dirname,'scan-progress.json'));
let browser = null;
let chromeProcess = null;
let captureStatus = { connected: false, launched: false, messages: [], graphqlResponses: 0, lastResponseAt: null, lastError: null };
const streams = new Set();

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const center = parsed.center || null;
    // Zero is a valid radius for a point search. Only missing values use the default.
    const radiusMeters = Number(parsed.radiusMeters ?? 2000);
    const cells = center ? cellsTouchingCircle(center.lat, center.lng, radiusMeters) : (parsed.cells || []);
    return { center, radiusMeters, cells, stops: parsed.stops || [], updatedAt: parsed.updatedAt || null };
  } catch (e) { if(e.code!=='ENOENT')throw e; return { center: null, radiusMeters: 2000, cells: [], stops: [], updatedAt: null }; }
}

function persist() {
  state.updatedAt = new Date().toISOString();
  // Replace the old file only after the full JSON snapshot has been written, so readers
  // never see a partial write.
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

function snapshot() {
  return { ...state, scan:scan.status(), capture: { ...captureStatus, messages: captureStatus.messages.slice(-30) } };
}

// Each event carries a full snapshot so a reconnecting dashboard can recover without
// replaying earlier events.
function broadcast(event, data = snapshot()) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of streams) res.write(payload);
}

function message(text, type = 'info') {
  captureStatus.messages.push({ at: new Date().toISOString(), type, text });
  captureStatus.messages = captureStatus.messages.slice(-60);
  broadcast('state');
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', part => { raw += part; if (raw.length > MAX_BODY) reject(new Error('Request body too large')); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

function geocodeAddress(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ q: query, format: 'jsonv2', limit: '1' }).toString();
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { 'user-agent': 'ShowcaseCellMap/0.1 (local user-requested address lookup)', accept: 'application/json' } }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', part => { body += part; });
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`Address lookup returned HTTP ${response.statusCode}`));
        try {
          const result = JSON.parse(body)[0];
          if (!result) return reject(new Error('No matching address found. Try adding a city or ZIP code.'));
          resolve({ lat: Number(result.lat), lng: Number(result.lon), label: result.display_name });
        } catch (error) { reject(error); }
      });
    });
    request.setTimeout(12000, () => request.destroy(new Error('Address lookup timed out')));
    request.on('error', reject);
  });
}

function validCoordinates(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

function setCenter(lat, lng, label, radiusMeters = 2000) {
  if (!validCoordinates(lat, lng)) throw new Error('Enter valid latitude and longitude.');
  const radius = Number(radiusMeters);
  if (!Number.isFinite(radius) || radius < 0 || radius > 10000) throw new Error('Radius must be between 0 and 10 km.');
  const cells = cellsTouchingCircle(lat, lng, radius);
  if(state.center?.lat!==lat || state.center?.lng!==lng || state.radiusMeters!==radius) scan.reset(); state.center = { lat, lng, label: label || `${lat.toFixed(6)}, ${lng.toFixed(6)}` };
  state.radiusMeters = radius;
  state.cells = cells;
  persist();
  return cells;
}

// Map results and detail responses nest records differently. Collect names by ID
// separately because a name may arrive without coordinates.
function extractStops(root) {
  const found = [];
  const nameById = new Map();
  const visited = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    const id = value.mapObjId ?? value.mapObjectId ?? value.id ?? value.guid;
    const name = value.name ?? value.title ?? value.displayName;
    if (id != null && typeof name === 'string' && name.trim()) nameById.set(String(id), name.trim());
    const stop = value.pgoPokestop ?? value.pgoPokéstop ?? value.pokestop ?? value.poi;
    if (stop && typeof stop === 'object') {
      const location = stop.location ?? stop.coordinates ?? value.location;
      const lat = Number(location?.latitude ?? location?.lat ?? location?.y);
      const lng = Number(location?.longitude ?? location?.lng ?? location?.lon ?? location?.x);
      if (validCoordinates(lat, lng)) {
        const stopId = String(value.mapObjId ?? value.mapObjectId ?? stop.mapObjId ?? stop.id ?? value.id ?? `${lat.toFixed(6)},${lng.toFixed(6)}`);
        found.push({ id: stopId, lat, lng, name: typeof (stop.name ?? value.name ?? stop.title) === 'string' ? (stop.name ?? value.name ?? stop.title).trim() : null });
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(root);
  return { found, nameById };
}

function applyGraphqlPayload(payload) {
  const text = JSON.stringify(payload);
  if (!text.includes('realityChannelMapObjectsByS2Cells') && !text.includes('PGO_POKESTOP')) {
    // Keep scanning other GraphQL calls for a detail response that supplies a name.
    const names = extractStops(payload).nameById;
    let enriched = false;
    for (const stop of state.stops) if (!stop.name && names.has(stop.id)) { stop.name = names.get(stop.id); enriched = true; }
    if (enriched) persist();
    return 0;
  }
  const { found, nameById } = extractStops(payload);
  // Overlapping views repeat stop IDs. Merge into existing records so a repeat capture
  // retains manual confirmation.
  const index=new Map(state.stops.map(s=>[s.id,s])); let changed = false;
  for (const item of found) {
    const cellToken = tokenFor(item.lat, item.lng);
    let stop = index.get(item.id);
    if (!stop) {
      stop = { ...item, cellToken, source: 'graphql', firstSeenAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(), showcase: false };
      index.set(stop.id,stop); state.stops.push(stop);
      changed = true;
    } else {
      stop.lastSeenAt = new Date().toISOString();
      if (item.name && item.name !== stop.name) { stop.name = item.name; changed = true; }
    }
    if (!stop.name && nameById.has(stop.id)) { stop.name = nameById.get(stop.id); changed = true; }
  }
  if (changed) persist();
  return found.length;
}

async function attachPage(page) {
  page.on('response', async response => {
    if (!gamePage(page) || !/graphql/i.test(response.url())) return;
    if ([401,403,429].includes(response.status())){
      try{if(response.request().postDataJSON()?.variables?.realityChannelMapObjectsByS2CellsInput)scan.deny()}catch{}
    }
    if(!response.ok())return;
    captureStatus.graphqlResponses += 1;
    captureStatus.lastResponseAt = new Date().toISOString();
    try {
      const payload = await response.json();
      // Save incidental stops too. The scanner separately checks which cells can count as
      // response evidence.
      const captured = applyGraphqlPayload(payload);
      if(payload.data?.realityChannelMapObjectsByS2Cells)scan.record(response.request(),payload,extractStops(payload).found);
      if (captured) message(`GraphQL response contained ${captured} PokéStop record(s); ${visibleStopCount()} unique stop(s) are in the included cells.`);
      else broadcast('state');
    } catch { broadcast('state'); }
  });
}

function visibleStopCount() {
  const tokens = new Set(state.cells.map(cell => cell.token));
  return state.stops.filter(stop => tokens.has(stop.cellToken)).length;
}

function findChrome() {
  if (process.env.SHOWCASE_CHROME_PATH && fs.existsSync(process.env.SHOWCASE_CHROME_PATH)) return process.env.SHOWCASE_CHROME_PATH;
  const roots = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(Boolean);
  const candidates = [];
  for (const root of roots) {
    candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  }
  return candidates.find(candidate => fs.existsSync(candidate));
}

function canReachCdp() {
  return new Promise(resolve => {
    const request = http.get(`http://127.0.0.1:${CDP_PORT}/json/version`, response => { response.resume(); resolve(response.statusCode === 200); });
    request.setTimeout(500, () => { request.destroy(); resolve(false); });
    request.on('error', () => resolve(false));
  });
}

async function startBrowser() {

  if (browser) {scan.command('locate');return {connected:true,reused:true}}
  let launched = false;
  // A dedicated game window can outlive the server. Reuse its debugging connection to
  // preserve the login across restarts.
  if (!(await canReachCdp())) {
    const executable = findChrome();
    if (!executable) throw new Error('Chrome or Edge was not found. Set SHOWCASE_CHROME_PATH to its executable path, then restart the local app.');
    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    chromeProcess = spawn(executable, [
      `--remote-debugging-port=${CDP_PORT}`, '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${PROFILE_DIR}`, '--no-first-run', '--no-default-browser-check',
      'https://pokemongo.com/en/map',
    ], { detached: true, stdio: 'ignore', windowsHide: false });
    chromeProcess.unref();
    launched = true;
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (await canReachCdp()) { ready = true; break; }
    }
    if (!ready) throw new Error('Chrome started but its local debugging endpoint did not become ready. Close other Chrome instances using this profile and retry.');
  }
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`, { timeout: 10000 });
  captureStatus.connected = true;
  captureStatus.launched = launched;
  captureStatus.lastError = null;
  browser.on('disconnected', () => { browser = null; captureStatus.connected = false; message('Chrome disconnected. Start capture again when the map is open.', 'warning'); });
  const contexts = browser.contexts();
  for (const context of contexts) {
    for (const page of context.pages()) attachPage(page);
    context.on('page', page => attachPage(page));
  }
  const context = contexts[0];
  if (!context) throw new Error('CDP connected, but the browser has no usable context. Restart capture to launch a dedicated browser window.');
  let page = contexts.flatMap(item => item.pages()).find(gamePage);
  if (!page) page = await context.newPage();
  if (!/pokemongo\.com/i.test(page.url())) await page.goto('https://pokemongo.com/en/map').catch(() => {});
  message('Connected. Sign in to the game to enable the PokéStops layer.');
  // The browser may connect before sign-in finishes. Wait for the embedded map before
  // trying to select the layer and center it.
  const initialize=async()=>{
    for(let i=0;i<300 && browser && !page.isClosed();i++){
      if(gamePage(page)&&page.frames().some(f=>f.url().includes('pokemongo.com'))){
        for(const frame of page.frames()){
          if(!/^https:\/\/(www\.)?pokemongo\.com\//.test(frame.url()))continue;
          if(await frame.locator('.gm-style').count().catch(()=>0)){
            if(!scan.status().running)scan.command('locate');
            return;
          }
        }
      }
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
  };
  initialize().catch(e=>message(e.message));
  return { connected: true, launched };
}

function sendFile(res, file, contentType) {
  fs.readFile(file, (error, body) => {
    if (error) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-cache' });
    res.end(body);
  });
}

import {createRequire} from 'node:module';
const leafletDir=path.dirname(createRequire(import.meta.url).resolve('leaflet'));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  try {
    if(!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(req.headers.host) || (req.headers.origin && req.headers.origin!=='http://'+req.headers.host))return json(res,403,{error:'Local requests only'});
    if(req.method==='POST' && url.pathname==='/api/scan'){
      const {action}=await readJson(req);scan.command(action);return json(res,200,scan.status());
    }
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, snapshot());
    if (req.method === 'POST' && url.pathname === '/api/viewport-grid') {
      const body = await readJson(req);
      return json(res, 200, cellsForBounds(body.bounds));
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'access-control-allow-origin': 'null' });
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/geocode') {
      const body = await readJson(req);
      if (!body.address || String(body.address).trim().length < 3) return json(res, 400, { error: 'Enter a street address.' });
      return json(res, 200, await geocodeAddress(String(body.address).trim()));
    }
    if (req.method === 'POST' && url.pathname === '/api/center') {
      const body = await readJson(req);
      if(scan.status().running)throw Error('Pause before changing the center.');
      const cells = setCenter(Number(body.lat), Number(body.lng), body.label, body.radiusMeters);
      if(browser)scan.command(['scan','calibrate'].includes(body.action)?body.action:'locate');
      message(`Center set to ${state.center.label}. The ${state.radiusMeters / 1000} km radius touches ${cells.length} level 14 cells; saved stops were retained.`);
      return json(res, 200, snapshot());
    }
    if (req.method === 'POST' && url.pathname === '/api/browser/start') {
      return json(res, 200, await startBrowser());
    }
    if (req.method === 'POST' && url.pathname === '/api/stop-name') {
      const body = await readJson(req);
      const stop = state.stops.find(item => item.id === body.id);
      if (!stop) return json(res, 404, { error: 'PokéStop not found.' });
      stop.name = String(body.name || '').trim() || null;
      persist(); broadcast('state'); return json(res, 200, snapshot());
    }
    if (req.method === 'POST' && url.pathname === '/api/showcase') {
      const body = await readJson(req);
      const stop = state.stops.find(item => item.id === body.id);
      if (!stop) return json(res, 404, { error: 'PokéStop not found.' });
      // Enforce one manual confirmation per cell. Inferred markers are computed by the UI
      // and never stored as confirmations.
      for (const item of state.stops) if (item.cellToken === stop.cellToken) item.showcase = false;
      stop.showcase = body.selected !== false;
      persist(); broadcast('state'); return json(res, 200, snapshot());
    }
    if (req.method === 'GET' && url.pathname === '/api/export.geojson') {
      const features = [];
      // Export whole target cells, including stops beyond the circle. GeoJSON rings repeat
      // the first point and use longitude first.
      const activeCellTokens = new Set(state.cells.map(cell => cell.token));
      for (const cell of state.cells) {
        features.push({ type: 'Feature', properties: { kind: 's2-cell', token: cell.token, level: 14, center: cell.isCenter, distanceToCellCenterMeters: cell.centerDistanceMeters, searchRadiusMeters: state.radiusMeters }, geometry: { type: 'Polygon', coordinates: [[...cell.corners.map(([lat, lng]) => [lng, lat]), [cell.corners[0][1], cell.corners[0][0]]]] } });
      }
      for (const stop of state.stops.filter(item => activeCellTokens.has(item.cellToken))) features.push({ type: 'Feature', properties: { kind: 'pokestop', id: stop.id, name: stop.name, cellToken: stop.cellToken, showcase: stop.showcase, source: stop.source }, geometry: { type: 'Point', coordinates: [stop.lng, stop.lat] } });
      res.writeHead(200, { 'content-type': 'application/geo+json; charset=utf-8', 'content-disposition': 'attachment; filename="showcase-cells.geojson"' });
      return res.end(JSON.stringify({ type: 'FeatureCollection', features }, null, 2));
    }
    if (req.method === 'GET' && url.pathname.startsWith('/vendor/leaflet/')) {
      const relative = url.pathname.slice('/vendor/leaflet/'.length).replace(/\.\./g, '');
      const file = path.join(leafletDir, relative);
      return sendFile(res, file, mime[path.extname(file)] || 'application/octet-stream');
    }
    if (req.method === 'GET' && url.pathname === '/') return sendFile(res, path.join(__dirname, 'public', 'index.html'), mime['.html']);
    if (req.method === 'GET' && ['/app.js', '/inference.js', '/style.css'].includes(url.pathname)) return sendFile(res, path.join(__dirname, 'public', url.pathname.slice(1)), mime[path.extname(url.pathname)]);
    res.writeHead(404); res.end('Not found');
  } catch (error) { json(res, 500, { error: error.message || 'Unexpected error' }); }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Showcase Cell Map running at http://127.0.0.1:${PORT}`);
  console.log(`Data file: ${DATA_FILE}`);
  console.log(`Chrome profile: ${PROFILE_DIR}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  // Keep the dedicated browser open when restarting the local app.
  for (const stream of streams)stream.end();
  server.close(() => process.exit(0));
});


