// Network Latency Test - browser client
// Flow: load site key -> render Turnstile -> server verifies token and returns region list and
//       IP-based location -> browser times HTTPS requests to each region (nearest first)
//       -> results split into selected and other Oracle Cloud region groups.
'use strict';

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__onTurnstileLoad';
const TURNSTILE_ACTION = 'latency-test';
const REQUEST_TIMEOUT_MS = 5000;
const PAUSE_BETWEEN_SAMPLES_MS = 50;

// Adaptive sampling. Step 1: every region gets QUICK_SAMPLES. Step 2: contenders (regions near
// the top of their group) keep sampling until their best time stops improving.
const QUICK_SAMPLES = 4;
const REFINE_MIN_SAMPLES = 12;     // minimum total samples for a contender
const REFINE_MAX_SAMPLES = 30;     // hard cap per region
const STABLE_WINDOW = 5;           // stop after this many samples with no meaningful improvement
const STABLE_EPS_MS = 0.5;         // "meaningful" improvement in best time
const CONTENDER_ABS_MS = 10;       // contender if within this many ms of the group leader...
const CONTENDER_PCT = 0.15;        // ...or within this fraction of the leader, whichever is larger
const MAX_CONTENDERS_PER_GROUP = 5;
const STEP1_PROGRESS_SHARE = 0.7;  // progress bar share for step 1

// Default scope: the regions nearest to the visitor. Distance reliably predicts the top candidates;
// far regions add run time without changing the answer. The Advanced picker overrides it.
const RECOMMENDED_COUNT = 5;   // nearest regions from the selected set, pre-chosen by default
const AREA_ORDER = ['North America', 'South America', 'Europe', 'Middle East & Africa', 'Asia Pacific'];

// Physics: light in optical fiber travels about 204 km per millisecond (refractive index ~1.47).
const FIBER_KM_PER_MS = 204;
const KM_PER_MI = 1.609344;

// Thresholds for the "indirect route" indicator on the fastest selected region.
const ROUTE_FLAG_MIN_EXTRA_MS = 25;  // measured best must exceed the floor by at least this
const ROUTE_FLAG_RATIO = 3;          // ...and be at least this multiple of the floor
// An other-region result is called out if it beats the best selected region by this much.
const OTHER_CALLOUT_MS = 5;


const $ = (id) => document.getElementById(id);

const state = {
  regions: null,   // set after successful verification
  client: null,
  loc: null,       // { lat, lon, source: 'ip' | 'browser', label }
  chosen: new Set(),   // region ids to test
  customized: false,   // true once the visitor changes the picker
  scope: null,         // 'recommended' | 'custom'
  results: [],
  running: false,
};

// ---------------------------------------------------------------------------
// Turnstile
// ---------------------------------------------------------------------------

async function initTurnstile() {
  let siteKey;
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Configuration error');
    siteKey = data.siteKey;
  } catch {
    setStatus('verify-status', 'Unable to load verification. Please refresh the page.', 'err');
    return;
  }

  window.__onTurnstileLoad = () => {
    window.turnstile.render('#turnstile', {
      sitekey: siteKey,
      action: TURNSTILE_ACTION,
      callback: onTurnstileToken,
      'expired-callback': () => {
        if (!state.regions) setStatus('verify-status', 'Verification expired. Please complete it again.', 'err');
      },
      'error-callback': () => {
        setStatus('verify-status', 'Verification could not load. Check that your browser or network is not blocking challenges.cloudflare.com.', 'err');
      },
    });
    setStatus('verify-status', 'Complete the check above to continue.');
  };

  const s = document.createElement('script');
  s.src = TURNSTILE_SRC;
  s.async = true;
  s.onerror = () => setStatus('verify-status', 'Verification could not load. Check that your browser or network is not blocking challenges.cloudflare.com.', 'err');
  document.head.appendChild(s);
}

async function onTurnstileToken(token) {
  setStatus('verify-status', 'Verifying...');
  try {
    const res = await fetch('/api/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
      cache: 'no-store',
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Verification failed.');

    state.regions = data.regions;
    state.client = data.client || {};
    if (isNum(state.client.lat) && isNum(state.client.lon)) {
      const place = [state.client.city, state.client.region, state.client.country].filter(Boolean).join(', ');
      state.loc = { lat: state.client.lat, lon: state.client.lon, source: 'ip', label: place || 'estimated from IP' };
    }
    updateLocationUi();
    buildPicker();
    applyRecommendation();

    setStatus('verify-status', 'Verified. You can start the test.', 'ok');
    $('btn-run').disabled = false;
    $('btn-locate').disabled = !('geolocation' in navigator);
  } catch (err) {
    setStatus('verify-status', `${err.message} Refreshing the check...`, 'err');
    if (window.turnstile) window.turnstile.reset('#turnstile');
  }
}

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------

function updateLocationUi() {
  if (!state.loc) {
    $('loc-text').textContent = 'Your location: unknown. Distances will not be shown.';
    return;
  }
  $('loc-text').textContent = state.loc.source === 'browser'
    ? `Your location: precise (from your browser, ${state.loc.label}).`
    : `Your location: ${state.loc.label} (estimated from your IP address; reflects your VPN's location if you use one).`;
}

function requestPreciseLocation() {
  if (!('geolocation' in navigator)) return;
  $('btn-locate').disabled = true;
  $('loc-text').textContent = 'Requesting location from your browser...';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      // Stays in the browser: used only for local distance math, never sent to the server.
      state.loc = { lat: latitude, lon: longitude, source: 'browser', label: `accuracy about ${Math.round(accuracy)} m` };
      updateLocationUi();
      if (!state.customized) applyRecommendation();
      if (state.results.length) {
        state.results.forEach(applyDistance);
        renderResults();
      }
    },
    () => {
      updateLocationUi();
      $('loc-text').textContent += ' Precise location was not shared.';
      $('btn-locate').disabled = false;
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 },
  );
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function distanceKmTo(r) {
  if (!state.loc || !isNum(r.lat) || !isNum(r.lon)) return null;
  return haversineKm(state.loc.lat, state.loc.lon, r.lat, r.lon);
}

// Adds/refreshes distance and theoretical-minimum fields on a result row
function applyDistance(row) {
  const km = distanceKmTo(row);
  row.distKm = km;
  row.minPossibleMs = km == null ? null : (2 * km) / FIBER_KM_PER_MS;
  return row;
}

// ---------------------------------------------------------------------------
// Measurement
// ---------------------------------------------------------------------------

// One timed request. Measures from request start until response headers arrive
// (time to first byte). The body is then drained so the connection can be reused.
async function probe(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(`${url}?_=${Math.random().toString(36).slice(2)}`, {
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    const ms = performance.now() - t0;
    const reqId = res.headers.get('opc-request-id') || '';
    await res.arrayBuffer().catch(() => {});
    return { ms, served: reqId.split(':')[0] || null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function newAccumulator(r) {
  return { r, times: [], attempts: 0, failures: 0, served: null };
}

// Opens (or re-opens) the connection with an uncounted warm-up request, then takes timed
// samples. With adaptive=false it takes exactly `count` samples. With adaptive=true it keeps
// going until the region has at least REFINE_MIN_SAMPLES and its best time has not improved
// by more than STABLE_EPS_MS over the last STABLE_WINDOW samples (cap REFINE_MAX_SAMPLES).
async function sampleRegion(acc, { count = 0, adaptive = false } = {}) {
  const warm = await probe(acc.r.url);   // absorbs DNS, TCP and TLS setup; not counted
  if (warm && !acc.served) acc.served = warm.served;

  let taken = 0;
  let sinceImprovement = 0;
  while (true) {
    if (!adaptive && taken >= count) break;
    if (adaptive) {
      const total = acc.attempts;
      if (total >= REFINE_MAX_SAMPLES) break;
      if (total >= REFINE_MIN_SAMPLES && sinceImprovement >= STABLE_WINDOW) break;
      if (total >= REFINE_MIN_SAMPLES && acc.failures === total) break; // unreachable
    }
    const prevBest = acc.times.length ? Math.min(...acc.times) : Infinity;
    const p = await probe(acc.r.url);
    acc.attempts++;
    taken++;
    if (p) {
      acc.times.push(p.ms);
      if (!acc.served) acc.served = p.served;
      sinceImprovement = p.ms < prevBest - STABLE_EPS_MS ? 0 : sinceImprovement + 1;
    } else {
      acc.failures++;
      sinceImprovement++;
    }
    await sleep(PAUSE_BETWEEN_SAMPLES_MS);
  }
}

function summarize(acc) {
  const r = acc.r;
  const sorted = [...acc.times].sort((a, b) => a - b);
  return applyDistance({
    region: r.region,
    location: r.location,
    selected: r.selected,
    lat: r.lat,
    lon: r.lon,
    expected: r.code,
    served: acc.served,
    verified: acc.served ? acc.served.toLowerCase().startsWith(`${r.code}-`) : false,
    samples: sorted.length,
    medianMs: median(sorted),
    minMs: sorted.length ? sorted[0] : null,
    jitterMs: jitter(acc.times),
    lossPct: acc.attempts ? Math.round((acc.failures / acc.attempts) * 100) : 100,
  });
}

// Chosen regions, nearest first when location is known.
function selectRegions() {
  const list = state.regions.filter((r) => state.chosen.has(r.region));
  if (!state.loc) return list;
  return list.map((r) => ({ r, km: distanceKmTo(r) })).sort((a, b) => a.km - b.km).map((x) => x.r);
}

// The RECOMMENDED_COUNT selected-set regions nearest to the visitor; all selected-set
// regions when the location is unknown.
function recommendedIds() {
  const pool = state.regions.filter((r) => r.selected);
  if (!state.loc) return pool.map((r) => r.region);
  return pool
    .map((r) => ({ id: r.region, km: distanceKmTo(r) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, RECOMMENDED_COUNT)
    .map((x) => x.id);
}

function applyRecommendation() {
  state.chosen = new Set(recommendedIds());
  state.customized = false;
  syncPicker();
}

// ---------------------------------------------------------------------------
// Region picker (Advanced)
// ---------------------------------------------------------------------------

function buildPicker() {
  const picker = $('picker');
  picker.replaceChildren();
  for (const area of AREA_ORDER) {
    const regions = state.regions.filter((r) => r.area === area);
    if (!regions.length) continue;
    // Selected-set regions first, then others, each alphabetically by location
    regions.sort((a, b) => (b.selected - a.selected) || a.location.localeCompare(b.location));

    const fs = document.createElement('fieldset');
    fs.className = 'area';
    const legend = document.createElement('legend');
    const areaLabel = document.createElement('label');
    const areaBox = document.createElement('input');
    areaBox.type = 'checkbox';
    areaBox.dataset.area = area;
    areaBox.addEventListener('change', () => {
      regions.forEach((r) => (areaBox.checked ? state.chosen.add(r.region) : state.chosen.delete(r.region)));
      state.customized = true;
      syncPicker();
    });
    areaLabel.append(areaBox, document.createTextNode(` ${area} (${regions.length})`));
    legend.appendChild(areaLabel);
    fs.appendChild(legend);

    for (const r of regions) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.dataset.region = r.region;
      box.addEventListener('change', () => {
        box.checked ? state.chosen.add(r.region) : state.chosen.delete(r.region);
        state.customized = true;
        syncPicker();
      });
      label.append(box, document.createTextNode(` ${r.location}`));
      if (!r.selected) {
        const tag = document.createElement('span');
        tag.className = 'tag-other';
        tag.textContent = 'other';
        label.appendChild(tag);
      }
      label.title = r.region;
      fs.appendChild(label);
    }
    picker.appendChild(fs);
  }
}

// Reflects state.chosen in every checkbox, area tri-state, count, recommendation text and button.
function syncPicker() {
  document.querySelectorAll('#picker input[data-region]').forEach((b) => { b.checked = state.chosen.has(b.dataset.region); });
  document.querySelectorAll('#picker input[data-area]').forEach((b) => {
    const ids = state.regions.filter((r) => r.area === b.dataset.area).map((r) => r.region);
    const n = ids.filter((id) => state.chosen.has(id)).length;
    b.checked = n === ids.length;
    b.indeterminate = n > 0 && n < ids.length;
  });
  $('pick-count').textContent = String(state.chosen.size);
  renderRecommendation();
  if (!state.running) $('btn-run').disabled = state.chosen.size === 0 || !state.regions;
}

function renderRecommendation() {
  const el = $('recommend');
  if (!state.regions) return;
  if (state.chosen.size === 0) {
    el.textContent = 'No regions chosen. Open "Advanced: choose regions" to pick some.';
    return;
  }
  const names = selectRegions().map((r) => r.location);
  if (!state.customized) {
    el.textContent = state.loc
      ? `Recommended for your location: ${names.join('; ')}.`
      : `Your location is unknown, so all ${names.length} selected regions will be tested.`;
  } else {
    el.textContent = names.length <= 6
      ? `Testing your chosen regions: ${names.join('; ')}.`
      : `Testing ${names.length} chosen regions, nearest first.`;
  }
}

function pickAll() {
  state.chosen = new Set(state.regions.map((r) => r.region));
  state.customized = true;
  syncPicker();
}

function pickNone() {
  state.chosen = new Set();
  state.customized = true;
  syncPicker();
}

// Regions near the top of each group (selected / other) after step 1.
function pickContenders(accs) {
  const picks = [];
  for (const selected of [true, false]) {
    const group = accs
      .filter((a) => a.r.selected === selected && a.times.length)
      .sort((a, b) => Math.min(...a.times) - Math.min(...b.times));
    if (!group.length) continue;
    const leader = Math.min(...group[0].times);
    const cutoff = leader + Math.max(CONTENDER_ABS_MS, leader * CONTENDER_PCT);
    picks.push(...group.filter((a) => Math.min(...a.times) <= cutoff).slice(0, MAX_CONTENDERS_PER_GROUP));
  }
  return picks;
}

async function runTest() {
  if (state.running || !state.regions) return;
  state.running = true;
  state.results = [];

  const targets = selectRegions();
  if (!targets.length) { state.running = false; return; }
  state.scope = state.customized ? 'custom' : 'recommended';
  const accs = targets.map(newAccumulator);
  setControlsDisabled(true);
  $('step-results').hidden = true;
  setProgress(0);

  // Step 1: quick check of every region
  for (let i = 0; i < accs.length; i++) {
    setStatus('run-status', `Step 1 of 2: quick check of all regions - ${accs[i].r.location} (${i + 1} of ${accs.length})...`);
    await sampleRegion(accs[i], { count: QUICK_SAMPLES });
    setProgress(((i + 1) / accs.length) * STEP1_PROGRESS_SHARE * 100);
  }

  // Step 2: refine the regions that could plausibly be the best in their group
  const contenders = pickContenders(accs);
  for (let i = 0; i < contenders.length; i++) {
    setStatus('run-status', `Step 2 of 2: fine-tuning the closest regions - ${contenders[i].r.location} (${i + 1} of ${contenders.length})...`);
    await sampleRegion(contenders[i], { adaptive: true });
    setProgress((STEP1_PROGRESS_SHARE + ((i + 1) / contenders.length) * (1 - STEP1_PROGRESS_SHARE)) * 100);
  }
  setProgress(100);

  state.results = accs.map(summarize);
  renderResults();

  setStatus('run-status', `Finished at ${new Date().toLocaleTimeString()}.`, 'ok');
  $('btn-run').textContent = 'Run again';
  setControlsDisabled(false);
  state.running = false;
}

function setControlsDisabled(disabled) {
  $('btn-run').disabled = disabled || state.chosen.size === 0;
  document.querySelectorAll('#picker input, .picker-tools button').forEach((el) => { el.disabled = disabled; });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function grouped() {
  const selected = state.results.filter((r) => r.selected).sort(byLatency);
  const other = state.results.filter((r) => !r.selected).sort(byLatency);
  return { selected, other };
}

function renderResults() {
  const { selected, other } = grouped();
  const tables = $('tables');
  tables.replaceChildren();

  if (selected.length) {
    tables.appendChild(buildGroup(
      'Selected Oracle Cloud regions',
      null,
      selected,
      false,
    ));
  }
  if (other.length) {
    tables.appendChild(buildGroup(
      'Other Oracle Cloud regions',
      'Additional Oracle Cloud regions outside the selected set, shown for comparison.',
      other,
      true,
    ));
  }

  renderSummary(selected, other);
  renderClient();
  $('step-results').hidden = false;
}

function buildGroup(title, note, rows, isOther) {
  const wrap = document.createElement('div');
  wrap.className = `region-group${isOther ? ' other' : ''}`;

  const h = document.createElement('h3');
  h.textContent = title;
  wrap.appendChild(h);

  if (note) {
    const p = document.createElement('p');
    p.className = 'group-note';
    p.textContent = note;
    wrap.appendChild(p);
  }

  const tw = document.createElement('div');
  tw.className = 'table-wrap';
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  const cols = [
    ['#', ''], ['Region', ''], ['Location', ''], ['Distance', 'num'], ['Min possible ms', 'num'],
    ['Best ms', 'num'], ['Median ms', 'num'], ['Jitter ms', 'num'], ['Loss', 'num'], ['Served from', ''],
  ];
  for (const [label, cls] of cols) {
    const th = document.createElement('th');
    th.textContent = label;
    if (cls) th.className = cls;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  rows.forEach((r, idx) => {
    const tr = document.createElement('tr');
    if (idx === 0 && r.minMs != null && !isOther) tr.className = 'best';

    const regionTd = document.createElement('td');
    regionTd.textContent = r.region;

    const cells = [
      td(String(idx + 1)),
      regionTd,
      td(r.location),
      td(fmtDist(r.distKm), 'num muted'),
      td(fmt(r.minPossibleMs), 'num muted'),
      td(fmt(r.minMs), `num ${latencyClass(r.minMs)}`),
      td(fmt(r.medianMs), 'num'),
      td(fmt(r.jitterMs), 'num'),
      td(`${r.lossPct}%`, 'num'),
      td(r.served ? `${r.served}${r.verified ? '' : ' (unexpected)'}` : 'n/a', r.verified ? 'tag-ok' : 'tag-warn'),
    ];
    cells.forEach((c) => tr.appendChild(c));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  tw.appendChild(table);
  wrap.appendChild(tw);
  return wrap;
}

function renderSummary(selected, other) {
  const ul = $('summary');
  ul.replaceChildren();
  const add = (text, cls) => {
    const li = document.createElement('li');
    li.textContent = text;
    if (cls) li.className = cls;
    ul.appendChild(li);
  };

  const bestSel = selected.find((r) => r.minMs != null);
  const bestOth = other.find((r) => r.minMs != null);

  if (!bestSel && !bestOth) {
    add('No regions responded. Your network may be blocking these connections.', 'flag');
    return;
  }

  if (bestSel) {
    add(`Fastest selected region: ${bestSel.location} (${bestSel.region}) at ${fmt(bestSel.minMs)} ms best, ${fmt(bestSel.medianMs)} ms median.`, 'lead');

    // Distance prediction vs measurement
    const nearestSel = selected.filter((r) => r.distKm != null).sort((a, b) => a.distKm - b.distKm)[0];
    if (nearestSel && nearestSel.region !== bestSel.region) {
      add(`The nearest selected region by distance is ${nearestSel.location} (${fmtDist(nearestSel.distKm)}), but your traffic reaches ${bestSel.location} faster. Network routing, not distance, decides the best region.`);
    } else if (nearestSel) {
      add(`This is also the nearest selected region by distance (${fmtDist(nearestSel.distKm)}).`);
    }

    // Indirect routing indicator
    if (bestSel.minPossibleMs != null) {
      const extra = bestSel.minMs - bestSel.minPossibleMs;
      const ratio = bestSel.minPossibleMs > 0 ? bestSel.minMs / bestSel.minPossibleMs : Infinity;
      if (extra >= ROUTE_FLAG_MIN_EXTRA_MS && ratio >= ROUTE_FLAG_RATIO) {
        add(`Possible indirect routing: ${bestSel.location} is about ${fmtDist(bestSel.distKm)} away (about ${fmt(bestSel.minPossibleMs)} ms minimum possible) but measured ${fmt(bestSel.minMs)} ms. Your internet provider may be sending this traffic the long way around.`, 'flag');
      }
    }
  }

  if (bestOth && (!bestSel || bestOth.minMs + OTHER_CALLOUT_MS <= bestSel.minMs)) {
    const gain = bestSel ? ` - ${fmt(bestSel.minMs - bestOth.minMs)} ms faster than the best selected region` : '';
    add(`Faster region outside the selected set: ${bestOth.location} (${bestOth.region})${gain}.`, 'flag');
  }

  const tested = selected.length + other.length;
  if (state.scope === 'recommended' && state.loc) {
    add(`Tested the ${tested} selected regions nearest to you. Open "Advanced: choose regions" to test more regions or a whole area.`, 'note');
  } else {
    add(`Tested ${tested} region${tested === 1 ? '' : 's'}.`, 'note');
  }
  if (state.loc && state.loc.source === 'ip') {
    add('Distances use a location estimated from your IP address. If you use a VPN, they reflect the VPN location. Use "Use my precise location" for exact distances.', 'note');
  }
}

function renderClient() {
  const dl = $('client');
  dl.replaceChildren();
  const c = state.client || {};
  const place = [c.city, c.region, c.country].filter(Boolean).join(', ');
  const rows = [
    ['Public IP', c.ip],
    ['Internet provider', c.isp ? `${c.isp}${c.asn ? ` (AS${c.asn})` : ''}` : null],
    ['Approximate location', place || null],
    ['Distance based on', state.loc ? (state.loc.source === 'browser' ? 'Precise browser location' : 'IP-based location') : null],
    ['Tested', new Date().toLocaleString()],
  ];
  for (const [k, v] of rows) {
    if (!v) continue;
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    dl.append(dt, dd);
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function toRows() {
  const { selected, other } = grouped();
  const header = ['Group', 'Rank', 'Region', 'Location', 'DistanceMi', 'DistanceKm', 'MinPossibleMs',
    'BestMs', 'MedianMs', 'JitterMs', 'Samples', 'LossPct', 'ServedFrom', 'Verified'];
  const mk = (r, i, group) => [
    group, i + 1, r.region, r.location,
    r.distKm == null ? '' : (r.distKm / KM_PER_MI).toFixed(0),
    r.distKm == null ? '' : r.distKm.toFixed(0),
    fmt(r.minPossibleMs), fmt(r.minMs), fmt(r.medianMs), fmt(r.jitterMs), r.samples, r.lossPct,
    r.served || '', r.verified ? 'yes' : 'no',
  ];
  return [
    header,
    ...selected.map((r, i) => mk(r, i, 'Selected')),
    ...other.map((r, i) => mk(r, i, 'Other')),
  ];
}

function contextLines() {
  const c = state.client || {};
  const place = [c.city, c.region, c.country].filter(Boolean).join(', ');
  return [
    `Tested: ${new Date().toISOString()}`,
    c.ip ? `Public IP: ${c.ip}` : null,
    c.isp ? `ISP: ${c.isp}${c.asn ? ` (AS${c.asn})` : ''}` : null,
    place ? `IP location: ${place}` : null,
    state.loc ? `Distance based on: ${state.loc.source === 'browser' ? 'precise browser location' : 'IP-based location'}` : null,
    state.scope ? `Regions tested: ${state.scope === 'recommended' ? 'recommended for location' : 'chosen manually'} (${state.results.length})` : null,
    `Browser: ${navigator.userAgent}`,
  ].filter(Boolean);
}

async function copyResults() {
  const text = [...contextLines(), '', ...toRows().map((r) => r.join('\t'))].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    flashButton('btn-copy', 'Copied');
  } catch {
    flashButton('btn-copy', 'Copy failed');
  }
}

function downloadCsv() {
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [...contextLines().map((l) => `# ${l}`), ...toRows().map((r) => r.map(esc).join(','))];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `latency-test-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function td(text, cls) {
  const el = document.createElement('td');
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

// Jitter as reported by common speed tests: mean absolute difference between consecutive samples.
function jitter(times) {
  if (times.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < times.length; i++) sum += Math.abs(times[i] - times[i - 1]);
  return sum / (times.length - 1);
}

function median(sorted) {
  if (!sorted.length) return null;
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

// Rank by best (lowest) time: network noise only ever adds delay, so the minimum is the
// steadiest indicator of path distance. Median breaks ties.
function byLatency(a, b) {
  const x = a.minMs == null ? Infinity : a.minMs;
  const y = b.minMs == null ? Infinity : b.minMs;
  const mx = a.medianMs == null ? Infinity : a.medianMs;
  const my = b.medianMs == null ? Infinity : b.medianMs;
  return x - y || mx - my || a.region.localeCompare(b.region);
}

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function fmt(v) { return v == null ? 'n/a' : v.toFixed(1); }
function fmtDist(km) { return km == null ? 'n/a' : `${Math.round(km / KM_PER_MI).toLocaleString()} mi`; }

function latencyClass(ms) {
  if (ms == null) return 'lat-bad';
  if (ms < 50) return 'lat-good';
  if (ms < 120) return 'lat-warn';
  return 'lat-bad';
}

function setStatus(id, text, kind) {
  const el = $(id);
  el.textContent = text;
  el.className = `status${kind ? ` ${kind}` : ''}`;
}

function setProgress(pct) { $('bar').style.width = `${pct}%`; }

function flashButton(id, text) {
  const b = $(id);
  const orig = b.textContent;
  b.textContent = text;
  setTimeout(() => { b.textContent = orig; }, 1500);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---------------------------------------------------------------------------

$('btn-run').addEventListener('click', runTest);
$('pick-reco').addEventListener('click', applyRecommendation);
$('pick-all').addEventListener('click', pickAll);
$('pick-none').addEventListener('click', pickNone);
$('btn-locate').addEventListener('click', requestPreciseLocation);
$('btn-copy').addEventListener('click', copyResults);
$('btn-csv').addEventListener('click', downloadCsv);
initTurnstile();
