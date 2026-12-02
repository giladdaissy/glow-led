'use strict';
(() => {
  const VERSION = 'v6';
  const $ = id => document.getElementById(id);

  // Show any error on screen (red bar at the top), so problems are visible on a phone too.
  function showError(text) {
    let bar = document.getElementById('errBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'errBar';
      bar.className = 'errbar';
      bar.onclick = () => bar.remove();
      document.body.prepend(bar);
    }
    bar.textContent = `⚠️ ${text}  (tap to hide)`;
    try { log(`ERROR: ${text}`, 'bad'); } catch {}
  }
  window.addEventListener('error', e => showError(`${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
  window.addEventListener('unhandledrejection', e => showError(`${e.reason?.name || 'Error'}: ${e.reason?.message || e.reason}`));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ================= Protocol (BJ_LED / MohuanLED — confirmed on this strip) =================
  // Service 0xEEA0, write characteristic 0xEE01 (write without response).
  // Full UUID strings (some browsers, e.g. Bluefy, don't accept short numbers).
  const uuid16 = n => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
  const SERVICES = [0xeea0, 0xee00, 0xffe0, 0xfff0, 0xffd5].map(uuid16);
  const CHAR_PREF = ['ee01', 'ee02', 'ffe1', 'fff3', 'ffd9'];
  const CMD = {
    on:     [0x69, 0x96, 0x02, 0x01, 0x01],
    off:    [0x69, 0x96, 0x02, 0x01, 0x00],
    color:  (r, g, b) => [0x69, 0x96, 0x05, 0x02, r, g, b, 0xff], // 4th byte is required by this strip
    effect: (mode, speed) => [0x69, 0x96, 0x03, 0x03, mode, speed], // speed: 1 = fast … 10 = slow
  };
  const MIN_GAP_MS = 25; // pause between BLE writes so the cheap controller keeps up

  // ================= Colour helpers =================
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  function hsv2rgb(h, s, v) {
    const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return [f(5), f(3), f(1)].map(x => Math.round(x * 255));
  }
  function rgb2hsv([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, max ? d / max : 0, max];
  }
  const hex2rgb = hex => { const n = parseInt(hex.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const rgb2hex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const ease = t => t * t * (3 - 2 * t);
  const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ');
  const shortId = u => { const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(u); return (m ? m[1] : u).toLowerCase(); };

  function colourName(h, s) {
    if (s < 0.12) return 'White';
    if (s < 0.55 && h >= 15 && h < 55) return 'Warm white';
    const names = [[12, 'Red'], [38, 'Orange'], [62, 'Yellow'], [90, 'Lime'], [150, 'Green'], [172, 'Mint'],
      [198, 'Cyan'], [222, 'Sky blue'], [252, 'Blue'], [285, 'Purple'], [318, 'Magenta'], [345, 'Pink'], [361, 'Red']];
    return names.find(([max]) => h < max)[1];
  }

  // ================= Data =================
  const PRESETS = ['#ff0000', '#ff5a00', '#ffb000', '#ffee00', '#80ff00', '#00ff40', '#00ffb0', '#00e5ff',
    '#0080ff', '#0010ff', '#7a00ff', '#d000ff', '#ff00a0', '#ff2a5a', '#ffb46b', '#ffffff'];

  const RAINBOW = ['#ff4d4d', '#ffd24d', '#4dff88', '#4dc3ff', '#b36cff'];
  const pv = {
    grad: cols => `linear-gradient(135deg, ${cols.join(', ')})`,
    fade: c => `radial-gradient(circle at 50% 50%, ${c} 0%, ${c}88 40%, #111 85%)`,
    cross: (a, b) => `linear-gradient(90deg, ${a}, ${b})`,
    strobe: c => `repeating-linear-gradient(90deg, ${c} 0 12px, #111 12px 24px)`,
    multiStrobe: () => 'repeating-linear-gradient(90deg, #ff4d4d 0 10px, #111 10px 20px, #4dff88 20px 30px, #111 30px 40px, #4d7bff 40px 50px, #111 50px 60px)',
    jump: cols => `linear-gradient(90deg, ${cols.map((c, i) => `${c} ${i * 100 / cols.length}% ${(i + 1) * 100 / cols.length}%`).join(', ')})`,
  };
  // Index = effect number sent to the strip.
  const EFFECTS = [
    ['Colour loop', pv.grad(RAINBOW)],
    ['Red fade', pv.fade('#ff3030')], ['Green fade', pv.fade('#30ff60')], ['Blue fade', pv.fade('#3060ff')],
    ['Yellow fade', pv.fade('#ffe030')], ['Cyan fade', pv.fade('#30f0ff')], ['Magenta fade', pv.fade('#ff30f0')],
    ['White fade', pv.fade('#ffffff')],
    ['Red ↔ Green', pv.cross('#ff3030', '#30ff60')], ['Red ↔ Blue', pv.cross('#ff3030', '#3060ff')],
    ['Green ↔ Blue', pv.cross('#30ff60', '#3060ff')],
    ['Rainbow fade', pv.grad(['#ff3030', '#ffa030', '#ffff30', '#30ff60', '#30c0ff', '#6030ff', '#ff30f0'])],
    ['Colour strobe', pv.multiStrobe()],
    ['Red strobe', pv.strobe('#ff3030')], ['Green strobe', pv.strobe('#30ff60')], ['Blue strobe', pv.strobe('#3060ff')],
    ['Yellow strobe', pv.strobe('#ffe030')], ['Cyan strobe', pv.strobe('#30f0ff')], ['Magenta strobe', pv.strobe('#ff30f0')],
    ['White strobe', pv.strobe('#ffffff')],
    ['Colour jump', pv.jump(['#ff3030', '#ffa030', '#ffff30', '#30ff60', '#30c0ff', '#6030ff', '#ff30f0'])],
    ['RGB jump', pv.jump(['#ff3030', '#30ff60', '#3060ff'])],
  ];

  // mode: fade | jump | strobe | breathe | flicker | random ; speed = seconds per colour
  const PRESET_SHOWS = [
    { id: 'rainbow', name: 'Rainbow', mode: 'fade', speed: 1.2, colors: ['#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff'] },
    { id: 'sunset', name: 'Sunset', mode: 'fade', speed: 4, colors: ['#ff2a00', '#ff7000', '#ff0050', '#8a00ff'] },
    { id: 'ocean', name: 'Ocean', mode: 'fade', speed: 3, colors: ['#0030ff', '#00c0ff', '#00ffb0', '#0070ff'] },
    { id: 'aurora', name: 'Aurora', mode: 'fade', speed: 5, colors: ['#00ff70', '#00ffd0', '#7000ff', '#00a0ff'] },
    { id: 'party', name: 'Party', mode: 'random', speed: 0.45, colors: [] },
    { id: 'disco', name: 'Disco', mode: 'jump', speed: 0.5, colors: ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'] },
    { id: 'breathe', name: 'Breathe', mode: 'breathe', speed: 4, colors: ['#7c6cff', '#ff5ea8'] },
    { id: 'candle', name: 'Candle', mode: 'flicker', speed: 1, colors: ['#ff7a10', '#ff9a30'] },
    { id: 'fire', name: 'Fire', mode: 'flicker', speed: 0.5, colors: ['#ff2000', '#ff7000'] },
    { id: 'police', name: 'Police', mode: 'strobe', speed: 0.3, colors: ['#ff0000', '#0000ff'] },
  ];

  // ================= Settings (saved in this browser) =================
  const KEY = 'glow.v1';
  const DEFAULTS = {
    tab: 'color', power: true, mode: 'color', h: 265, s: 0.75, bri: 100, effect: 0, fxSpeed: 6, showId: 'rainbow',
    favs: ['#ff0000', '#ffb46b', '#00e5ff', '#ff3ea5'], myShows: [], deviceId: null, deviceName: null,
    draft: { name: '', colors: ['#ff0040', '#ffa000', '#7c00ff'], mode: 'fade', speed: 55 },
  };
  let S;
  try { S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { S = { ...DEFAULTS }; }
  let saveTimer;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(S)), 250); };

  // ================= Log (page + local server) =================
  const logEl = $('log');
  // Served by server.py (computer or phone on home Wi-Fi) → mirror the log to page-log.txt
  const LOCAL = location.protocol === 'http:' && location.port === '8000';
  function log(msg, cls = '') {
    const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
    const d = document.createElement('div');
    if (cls) d.className = 'l-' + cls;
    d.textContent = line;
    logEl.appendChild(d);
    while (logEl.childNodes.length > 300) logEl.firstChild.remove();
    logEl.scrollTop = logEl.scrollHeight;
    if (LOCAL) fetch('/log', { method: 'POST', body: line, keepalive: true }).catch(() => {});
  }

  // ================= Bluetooth =================
  let device = null, ch = null, userDisconnect = false, connecting = false, reconnectTimer = null, attempts = 0;
  let chain = Promise.resolve();

  // All writes go through one queue, so two writes never overlap.
  function write(bytes, quiet = false) {
    const c = ch;
    if (!c) return Promise.resolve(false);
    const data = new Uint8Array(bytes);
    const p = chain.then(async () => {
      if (c !== ch) return false;
      try {
        if (c.properties.writeWithoutResponse && c.writeValueWithoutResponse) await c.writeValueWithoutResponse(data);
        else if (c.writeValueWithResponse) await c.writeValueWithResponse(data);
        else await c.writeValue(data);
        if (!quiet) log(`→ ${hex(data)}`, 'tx');
        return true;
      } catch (e) {
        log(`✗ write failed: ${e.name}: ${e.message}`, 'bad');
        return false;
      } finally { await sleep(MIN_GAP_MS); }
    });
    chain = p.catch(() => {});
    return p;
  }

  // Colours: only the newest one waits in line, and nothing is sent if it didn't change.
  let pendingRGB = null, pumping = false, lastSentKey = '';
  function sendColor(rgb) { pendingRGB = rgb; if (!pumping) pump(); }
  async function pump() {
    pumping = true;
    while (pendingRGB) {
      const rgb = pendingRGB; pendingRGB = null;
      const key = rgb.join(',');
      if (key === lastSentKey || !ch) continue;
      if (await write(CMD.color(...rgb), true)) lastSentKey = key;
    }
    pumping = false;
  }
  const sendCmd = bytes => { lastSentKey = ''; return write(bytes); };

  const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(`${what} timed out`); })]);

  async function findChar(server) {
    for (const s of SERVICES) {
      let svc;
      try { svc = await server.getPrimaryService(s); } catch { continue; }
      const chars = await svc.getCharacteristics();
      const rank = c => { const i = CHAR_PREF.indexOf(shortId(c.uuid)); return i < 0 ? 99 : i; };
      const writable = chars.filter(c => c.properties.write || c.properties.writeWithoutResponse).sort((a, b) => rank(a) - rank(b));
      if (writable.length) return writable[0];
    }
    throw new Error('no writable characteristic found');
  }

  // Errors from some browsers are plain strings or objects, not Error objects.
  function describeErr(e) {
    if (e == null) return String(e);
    if (typeof e !== 'object') return `${typeof e}: ${e}`;
    const parts = [e.name, e.message, e.code].filter(v => v !== undefined && v !== '');
    if (parts.length) return parts.join(': ');
    try { return JSON.stringify(e) || Object.prototype.toString.call(e); } catch { return Object.prototype.toString.call(e); }
  }
  const isCancel = e => /cancel|abort|chooser/i.test(describeErr(e));
  const hooked = new WeakSet(); // (don't add properties to the device object: some browsers freeze it)
  function hookDevice(d) {
    if (hooked.has(d)) return;
    hooked.add(d);
    d.addEventListener('gattserverdisconnected', onDisconnected);
  }

  async function pickDevice() {
    log('Connect tapped');
    if (!navigator.bluetooth) {
      showError('This browser has no Bluetooth. On iPhone, open this page in the Bluefy app.');
      return;
    }
    userDisconnect = false;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    setConn('picking');
    // Try the normal request first; if the browser rejects it (not a user cancel), try simpler forms.
    const tries = [
      ['name prefix', { filters: [{ namePrefix: 'BJ_' }], optionalServices: SERVICES }],
      ['exact name', { filters: [{ name: 'BJ_LED' }], optionalServices: SERVICES }],
      ['all devices', { acceptAllDevices: true, optionalServices: SERVICES }],
    ];
    let picked = null, lastErr = null;
    for (const [label, opts] of tries) {
      try {
        picked = await navigator.bluetooth.requestDevice(opts);
        log(`Picker (${label}) → ${picked.name || 'device'}`);
        break;
      } catch (e) {
        lastErr = e;
        log(`Picker (${label}) failed: ${describeErr(e)}`, 'warn');
        if (isCancel(e)) break; // the user closed the list: don't pop it up again
      }
    }
    if (!picked) {
      if (lastErr && !isCancel(lastErr)) showError(`Couldn’t open the device list: ${describeErr(lastErr)}`);
      setConn(device && !userDisconnect && attempts ? 'reconnecting' : 'off');
      return;
    }
    device = picked;
    attempts = 0;
    hookDevice(device);
    await connectNow();
  }

  async function connectNow() {
    if (!device || connecting) return;
    clearTimeout(reconnectTimer); reconnectTimer = null;
    connecting = true;
    setConn(attempts ? 'reconnecting' : 'connecting');
    try {
      const server = await withTimeout(device.gatt.connect(), 12000, 'connect');
      ch = await findChar(server);
      attempts = 0;
      S.deviceId = device.id; S.deviceName = device.name; save();
      log(`Connected to ${device.name} (channel ${shortId(ch.uuid)})`, 'ok');
      setConn('connected');
      applyMode(true);
    } catch (e) {
      ch = null;
      log(`connect failed: ${e.message}`, 'bad');
      connecting = false;
      try { device.gatt.disconnect(); } catch {}
      if (!userDisconnect) scheduleReconnect();
    } finally { connecting = false; }
  }

  function onDisconnected() {
    ch = null;
    stopShow();
    if (userDisconnect) { setConn('off'); return; }
    log('Strip disconnected — reconnecting…', 'warn');
    scheduleReconnect();
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    const delay = Math.min(15000, 1000 * 2 ** Math.min(attempts, 4));
    attempts++;
    setConn('reconnecting');
    reconnectTimer = setTimeout(connectNow, delay);
  }

  // Try to reconnect to the strip used last time, without the picker (Chrome only, if supported).
  async function tryRemembered() {
    if (!navigator.bluetooth?.getDevices || !S.deviceId) return;
    try {
      const list = await navigator.bluetooth.getDevices();
      const d = list.find(x => x.id === S.deviceId);
      if (!d) return;
      device = d; hookDevice(d);
      log(`Found ${d.name || 'the strip'} from last time, connecting…`);
      if (d.watchAdvertisements) {
        try {
          const ac = new AbortController();
          const seen = new Promise(res => d.addEventListener('advertisementreceived', res, { once: true }));
          await d.watchAdvertisements({ signal: ac.signal });
          await withTimeout(seen, 6000, 'advertisement').catch(() => {});
          ac.abort();
        } catch {}
      }
      await connectNow();
    } catch (e) { log(`Auto-connect skipped: ${e.message}`); }
  }

  function forgetDevice() {
    userDisconnect = true;
    clearTimeout(reconnectTimer); reconnectTimer = null; attempts = 0;
    try { device?.gatt?.disconnect(); } catch {}
    try { device?.forget?.(); } catch {}
    device = null; ch = null;
    S.deviceId = null; S.deviceName = null; save();
    setConn('off');
    log('Disconnected and forgot the strip');
  }

  // ================= Connection UI =================
  function setConn(state) {
    const chip = $('connChip');
    chip.className = 'chip ' + (state === 'picking' ? 'connecting' : state);
    chip.textContent = {
      off: 'Not connected', picking: 'Connecting…', connecting: 'Connecting…',
      connected: device?.name || 'Connected', reconnecting: 'Reconnecting…', unsupported: 'No Bluetooth',
    }[state];
    const card = $('connectCard'), btn = $('btnConnect');
    card.hidden = state === 'connected';
    const T = {
      off: ['Connect your strip', 'Plug it in, close the MohuanLED phone app, then tap Connect.', 'Connect', false],
      picking: ['Pick your strip', 'In the pop-up, click BJ_LED, then Pair.', 'Connect', true],
      connecting: ['Connecting…', 'This takes a few seconds.', 'Connect', true],
      reconnecting: ['Lost the strip, reconnecting…', 'Trying again by itself. Is it plugged in? You can also pick it again.', 'Pick again', false],
      unsupported: ['This browser can’t use Bluetooth', 'On a computer, use Google Chrome. On iPhone, use the free Bluefy app.', 'Connect', true],
    }[state];
    if (T) { $('connTitle').textContent = T[0]; $('connSub').textContent = T[1]; btn.textContent = T[2]; btn.disabled = T[3]; }
  }

  // ================= Modes: colour / effect / show =================
  const currentRGB = () => hsv2rgb(S.h, S.s, 1);
  const withBrightness = rgb => rgb.map(v => Math.round(v * S.bri / 100));

  function setGlow(rgb) {
    document.documentElement.style.setProperty('--glow', `rgb(${rgb.join(',')})`);
  }
  function output(rgb) {          // rgb before brightness
    setGlow(rgb);
    if (S.power) sendColor(withBrightness(rgb));
  }

  function applyMode(sendOn) {
    stopShow();
    if (S.mode !== 'screen' && syncOn) stopSync();
    if (S.mode === 'screen' && !syncOn) S.mode = 'color';
    if (!S.power) {
      pendingRGB = null;
      sendCmd(CMD.off);
    } else {
      if (sendOn) sendCmd(CMD.on);
      lastSentKey = '';
      if (S.mode === 'color') output(currentRGB());
      else if (S.mode === 'effect') sendCmd(CMD.effect(S.effect, 11 - S.fxSpeed));
      else if (S.mode === 'show') startShow(findShow(S.showId));
      else if (S.mode === 'screen') syLastOut = null; // sync loop keeps driving the colour
    }
    render();
    save();
  }

  function setPower(on) { S.power = on; applyMode(true); }
  function ensureOn() { if (!S.power) { S.power = true; return true; } return false; }

  function chooseColour(h, s) {
    S.h = h; S.s = s;
    const switched = S.mode !== 'color';
    S.mode = 'color';
    if (ensureOn() || switched) applyMode(true);
    else { output(currentRGB()); renderHero(); placeThumb(); renderActive(); save(); }
  }
  function chooseEffect(i) { S.mode = 'effect'; S.effect = i; ensureOn(); applyMode(true); }
  function chooseShow(id) {
    if (S.mode === 'show' && S.showId === id && S.power) { S.mode = 'color'; applyMode(false); return; } // tap again = stop
    S.mode = 'show'; S.showId = id; ensureOn(); applyMode(true);
  }

  // ================= Show engine (runs in this page) =================
  let showTimer = null;
  const speedSec = v => +(10 * Math.pow(0.015, v / 100)).toFixed(2); // slider 0..100 → 10 s … 0.15 s per colour
  const draftShow = () => ({ id: '__draft', name: S.draft.name.trim() || 'Your show', colors: S.draft.colors, mode: S.draft.mode, speed: speedSec(S.draft.speed) });
  const findShow = id => PRESET_SHOWS.find(s => s.id === id) || S.myShows.find(s => s.id === id) || (id === '__draft' ? draftShow() : PRESET_SHOWS[0]);

  const rnd = i => { const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
  const noise = x => { const i = Math.floor(x), f = x - i; return rnd(i) + (rnd(i + 1) - rnd(i)) * ease(f); };

  function showColor(show, t) {
    const cols = (show.colors.length ? show.colors : ['#ffffff']).map(hex2rgb);
    const n = cols.length, T = Math.max(0.08, show.speed), x = t / T, k = Math.floor(x), f = x - k;
    switch (show.mode) {
      case 'fade':   return mix(cols[k % n], cols[(k + 1) % n], ease(f));
      case 'jump':   return cols[k % n];
      case 'strobe': { const half = Math.floor(t / (T / 2)); return half % 2 ? [0, 0, 0] : cols[Math.floor(half / 2) % n]; }
      case 'breathe': { const v = 0.06 + 0.94 * (0.5 - 0.5 * Math.cos(f * 2 * Math.PI)); return cols[k % n].map(c => Math.round(c * v)); }
      case 'flicker': {
        const v = 0.45 + 0.55 * noise(t * 7 / T) * (0.8 + 0.2 * noise(t * 23 / T + 50));
        return mix(cols[0], cols[(1) % n], noise(t * 3 / T + 100)).map(c => Math.round(c * v));
      }
      case 'random': {
        const pick = j => show.colors.length ? cols[Math.floor(rnd(j) * n)] : hsv2rgb(rnd(j) * 360, 1, 1);
        return mix(pick(k - 1), pick(k), Math.min(1, f / 0.2));
      }
    }
    return cols[0];
  }

  function startShow(show) {
    stopShow();
    const start = performance.now();
    const tick = () => output(showColor(show, (performance.now() - start) / 1000));
    tick();
    showTimer = setInterval(tick, 50); // 20 updates per second
  }
  function stopShow() { clearInterval(showTimer); showTimer = null; }

  // ================= Rendering =================
  function renderHero() {
    const orb = $('orb');
    $('btnPower').classList.toggle('on', S.power);
    orb.className = 'orb';
    orb.style.filter = `brightness(${0.45 + 0.55 * S.bri / 100})`;
    if (!S.power) {
      orb.classList.add('off');
      $('heroMode').textContent = 'Off'; $('heroTitle').textContent = 'Lights off'; $('heroSub').textContent = 'Tap ⏻ to turn on';
      return;
    }
    if (S.mode === 'color') {
      $('heroMode').textContent = 'Colour'; $('heroTitle').textContent = colourName(S.h, S.s);
      $('heroSub').textContent = `Brightness ${S.bri}%`;
    } else if (S.mode === 'effect') {
      const [name, css] = EFFECTS[S.effect] || EFFECTS[0];
      orb.classList.add('fx'); orb.style.filter = '';
      document.documentElement.style.setProperty('--fx', css);
      $('heroMode').textContent = 'Effect'; $('heroTitle').textContent = name;
      $('heroSub').textContent = `Speed ${S.fxSpeed}/10 · runs on the strip`;
    } else if (S.mode === 'screen') {
      $('heroMode').textContent = 'Screen sync'; $('heroTitle').textContent = 'Following your screen';
      $('heroSub').textContent = `Brightness ${S.bri}%`;
    } else {
      $('heroMode').textContent = 'Show'; $('heroTitle').textContent = findShow(S.showId).name;
      $('heroSub').textContent = `Brightness ${S.bri}%`;
    }
  }

  function renderActive() {
    const curHex = rgb2hex(currentRGB());
    document.querySelectorAll('#presets .sw, #favs .sw').forEach(el =>
      el.classList.toggle('active', S.power && S.mode === 'color' && el.dataset.hex === curHex));
    document.querySelectorAll('#fxGrid .tile').forEach(el =>
      el.classList.toggle('active', S.power && S.mode === 'effect' && +el.dataset.i === S.effect));
    document.querySelectorAll('#showGrid .tile, #myShowGrid .tile').forEach(el =>
      el.classList.toggle('active', S.power && S.mode === 'show' && el.dataset.id === S.showId));
  }

  function swatch(hexVal, onDelete) {
    const b = document.createElement('button');
    b.className = 'sw'; b.style.background = hexVal; b.dataset.hex = hexVal; b.title = hexVal;
    b.onclick = () => { const [h, s] = rgb2hsv(hex2rgb(hexVal)); chooseColour(h, s); };
    if (onDelete) {
      const x = document.createElement('span'); x.className = 'x'; x.textContent = '×'; x.title = 'Remove';
      x.onclick = e => { e.stopPropagation(); onDelete(); };
      b.appendChild(x);
    }
    return b;
  }
  function renderSwatches() {
    $('presets').replaceChildren(...PRESETS.map(h => swatch(h)));
    $('favs').replaceChildren(...S.favs.map((h, i) => swatch(h, () => { S.favs.splice(i, 1); save(); renderSwatches(); })));
    renderActive();
  }

  function showPreview(show) {
    if (show.mode === 'random' && !show.colors.length) return pv.grad(RAINBOW);
    if (show.mode === 'strobe') return pv.jump(show.colors.flatMap(c => [c, '#111']));
    if (show.mode === 'jump') return pv.jump(show.colors);
    if (show.colors.length === 1) return pv.fade(show.colors[0]);
    return pv.grad(show.colors);
  }
  function tile(name, css, data, onClick, onDelete) {
    const b = document.createElement('button');
    b.className = 'tile';
    Object.assign(b.dataset, data);
    b.innerHTML = `<div class="pv"></div><b></b>`;
    b.querySelector('.pv').style.background = css;
    b.querySelector('b').textContent = name;
    b.onclick = onClick;
    if (onDelete) {
      const x = document.createElement('span'); x.className = 'del'; x.textContent = '✕'; x.title = 'Delete';
      x.onclick = e => { e.stopPropagation(); onDelete(); };
      b.appendChild(x);
    }
    return b;
  }
  function renderEffects() {
    $('fxGrid').replaceChildren(...EFFECTS.map(([name, css], i) => tile(name, css, { i }, () => chooseEffect(i))));
  }
  function renderShows() {
    $('showGrid').replaceChildren(...PRESET_SHOWS.map(s => tile(s.name, showPreview(s), { id: s.id }, () => chooseShow(s.id))));
    $('myShowGrid').replaceChildren(...S.myShows.map(s => tile(s.name, showPreview(s), { id: s.id }, () => chooseShow(s.id), () => {
      if (!confirm(`Delete “${s.name}”?`)) return;
      S.myShows = S.myShows.filter(x => x.id !== s.id);
      if (S.mode === 'show' && S.showId === s.id) { S.mode = 'color'; applyMode(false); }
      save(); renderShows();
    })));
    $('myShowsEmpty').hidden = S.myShows.length > 0;
    renderActive();
  }

  function renderBuilder() {
    const wrap = $('bColors');
    const chips = S.draft.colors.map((c, i) => {
      const b = document.createElement('button');
      b.className = 'c'; b.style.background = c; b.title = 'Remove';
      b.onclick = () => { if (S.draft.colors.length > 1) { S.draft.colors.splice(i, 1); draftChanged(); } };
      return b;
    });
    const add = document.createElement('label');
    add.className = 'add'; add.title = 'Add a colour';
    add.innerHTML = '+<input type="color" value="#00c8ff">';
    add.querySelector('input').addEventListener('change', e => {
      if (S.draft.colors.length < 12) { S.draft.colors.push(e.target.value); draftChanged(); }
    });
    wrap.replaceChildren(...chips, add);
    document.querySelectorAll('#bMode button').forEach(b => b.classList.toggle('active', b.dataset.mode === S.draft.mode));
    $('bSpeed').value = S.draft.speed;
    $('bName').value = S.draft.name;
    const sec = speedSec(S.draft.speed);
    $('bSpeedVal').textContent = `(${S.draft.mode === 'strobe' || S.draft.mode === 'breathe' ? 'one cycle' : 'one colour'} every ${sec < 1 ? sec.toFixed(2) : sec.toFixed(1)} s)`;
  }
  function draftChanged() {
    save(); renderBuilder();
    if (S.mode === 'show' && S.showId === '__draft' && S.power) startShow(draftShow()); // live preview
  }

  // ----- Colour wheel -----
  const wheel = $('wheel'), thumb = $('thumb');
  function drawWheel() {
    const dpr = window.devicePixelRatio || 1, size = Math.round(wheel.clientWidth * dpr);
    if (!size) return;
    wheel.width = wheel.height = size;
    const ctx = wheel.getContext('2d'), img = ctx.createImageData(size, size), R = size / 2;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = x - R + 0.5, dy = y - R + 0.5, d = Math.hypot(dx, dy);
      if (d > R) continue;
      const [r, g, b] = hsv2rgb((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, d / R, 1);
      const o = (y * size + x) * 4;
      img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = clamp((R - d) * 2, 0, 1) * 255;
    }
    ctx.putImageData(img, 0, 0);
    placeThumb();
  }
  function placeThumb() {
    const R = wheel.clientWidth / 2, a = S.h * Math.PI / 180;
    thumb.style.left = `${R + Math.cos(a) * S.s * R}px`;
    thumb.style.top = `${R + Math.sin(a) * S.s * R}px`;
  }
  function wheelPick(e) {
    const rect = wheel.getBoundingClientRect(), R = rect.width / 2;
    const dx = e.clientX - rect.left - R, dy = e.clientY - rect.top - R;
    chooseColour((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, clamp(Math.hypot(dx, dy) / R, 0, 1));
  }
  let dragging = false;
  wheel.addEventListener('pointerdown', e => { dragging = true; wheel.setPointerCapture(e.pointerId); wheelPick(e); });
  wheel.addEventListener('pointermove', e => { if (dragging) wheelPick(e); });
  wheel.addEventListener('pointerup', () => { dragging = false; });
  wheel.addEventListener('pointercancel', () => { dragging = false; });
  window.addEventListener('resize', drawWheel);

  function render() { renderHero(); renderActive(); placeThumb(); }

  // ================= Screen sync (desktop Chrome) =================
  const SY_DEF = { mode: 'vivid', region: 'edges', dark: 'off', smooth: 60, sat: 30, rate: 15 };
  S.sync = { ...SY_DEF, ...(S.sync || {}) };
  const canSync = !!navigator.mediaDevices?.getDisplayMedia && !/Mobi|iPhone|iPad|Android/i.test(navigator.userAgent);
  const SW = 64, SH = 36; // frames are shrunk to this tiny size before averaging
  const sCanvas = $('syncCanvas');
  const sctx = sCanvas.getContext('2d', { willReadFrequently: true });
  let syncOn = false, syncStream = null, syncTrack = null, syncReader = null, syncVideo = null;
  let syncFrameTimer = null, syncStepTimer = null, syncStatsTimer = null;
  let syTarget = null, syCur = null, syLastOut = null, syLastT = 0, syLastSample = 0, syDark = false, sySends = 0;

  const inEdges = (x, y) => x < SW * 0.2 || x >= SW * 0.8 || y < SH * 0.2 || y >= SH * 0.8;
  const inCenter = (x, y) => x >= SW * 0.25 && x < SW * 0.75 && y >= SH * 0.25 && y < SH * 0.75;

  // Work out one colour from the tiny frame on the canvas.
  function analyse() {
    const px = sctx.getImageData(0, 0, SW, SH).data;
    const region = S.sync.region, vivid = S.sync.mode === 'vivid';
    let n = 0, lum = 0, sr = 0, sg = 0, sb = 0, wr = 0, wg = 0, wb = 0, wt = 0;
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
      if (region === 'edges' && !inEdges(x, y)) continue;
      if (region === 'center' && !inCenter(x, y)) continue;
      const i = (y * SW + x) * 4, r = px[i], g = px[i + 1], b = px[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      n++; lum += max;
      sr += r * r; sg += g * g; sb += b * b;
      if (vivid) {
        const v = max / 255, s = max ? (max - min) / max : 0;
        if (v > 0.1 && !(s < 0.15 && v > 0.75)) { // skip near-black and near-white pixels
          const w = s * s * v + 1e-4;
          wr += r * w; wg += g * w; wb += b * w; wt += w;
        }
      }
    }
    if (!n) return;
    const L = lum / n / 255; // how bright the screen area is overall
    let c;
    if (vivid && wt > n * 0.002) {
      c = [wr / wt, wg / wt, wb / wt];
      const m = Math.max(...c) || 1, level = clamp(L / 0.5, 0, 1);
      c = c.map(v => v / m * 255 * level);
    } else {
      c = [Math.sqrt(sr / n), Math.sqrt(sg / n), Math.sqrt(sb / n)];
    }
    let [h, s, v] = rgb2hsv(c.map(x => Math.round(clamp(x, 0, 255))));
    s = clamp(s * (1 + S.sync.sat / 50), 0, 1);
    // Dark screen: go dark (or keep a dim glow). Two thresholds stop flicker at the edge.
    syDark = syDark ? v < 0.1 : v < 0.06;
    syTarget = syDark ? (S.sync.dark === 'dim' ? hsv2rgb(h, s, 0.06) : [0, 0, 0]) : hsv2rgb(h, s, v);
  }

  // Fade the current colour toward the target, then send it if it really changed.
  function step(now = performance.now()) {
    if (!syTarget) return;
    const dt = syLastT ? Math.min(1, (now - syLastT) / 1000) : 1;
    syLastT = now;
    const k = S.sync.smooth / 100, a = k ? 1 - Math.pow(k, dt * 15) : 1;
    syCur = syCur ? syCur.map((v, i) => v + (syTarget[i] - v) * a) : [...syTarget];
    const out = syCur.map(v => Math.round(clamp(v, 0, 255)));
    if (syLastOut) {
      const diff = Math.max(...out.map((v, i) => Math.abs(v - syLastOut[i])));
      const reachedBlack = out.every(v => v === 0) && !syLastOut.every(v => v === 0);
      if (diff < 2 && !reachedBlack) return;
    }
    syLastOut = out; sySends++;
    output(out);
  }

  function sample(source) {
    const now = performance.now();
    if (now - syLastSample < 1000 / S.sync.rate) return;
    syLastSample = now;
    sctx.drawImage(source, 0, 0, SW, SH);
    analyse(); step(now);
  }

  // Preferred: read frames straight from the stream (not slowed down in background tabs).
  async function runProcessor() {
    const proc = new MediaStreamTrackProcessor({ track: syncTrack });
    syncReader = proc.readable.getReader();
    while (syncOn) {
      let r;
      try { r = await syncReader.read(); } catch { break; }
      if (r.done) break;
      try { sample(r.value); } finally { r.value.close(); }
    }
  }
  // Fallback: a hidden video element + a timer.
  async function runVideo() {
    syncVideo = document.createElement('video');
    syncVideo.muted = true; syncVideo.playsInline = true; syncVideo.srcObject = syncStream;
    await syncVideo.play().catch(() => {});
    restartVideoTimer();
  }
  function restartVideoTimer() {
    clearInterval(syncFrameTimer);
    if (syncVideo) syncFrameTimer = setInterval(() => { if (syncVideo.readyState >= 2) sample(syncVideo); }, 1000 / S.sync.rate);
  }

  function syncMsg(html) { const m = $('syncMsg'); m.innerHTML = html || ''; m.classList.toggle('show', !!html); }

  async function startSync() {
    if (syncOn) return;
    syncMsg('');
    try {
      syncStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30, displaySurface: 'monitor' }, audio: false,
        selfBrowserSurface: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'include',
      });
    } catch (e) {
      log(`Screen share not started: ${e.name}: ${e.message}`, 'warn');
      syncMsg(e.name === 'NotAllowedError'
        ? 'Screen sharing was cancelled. If your Mac said Chrome needs permission: open <b>System Settings → Privacy &amp; Security → Screen &amp; System Audio Recording</b>, turn on <b>Google Chrome</b>, then quit and reopen Chrome.'
        : `Couldn’t start screen sharing: ${e.message}`);
      return;
    }
    syncTrack = syncStream.getVideoTracks()[0];
    syncTrack.addEventListener('ended', () => stopSync('sharing ended'));
    syncOn = true; syTarget = syCur = syLastOut = null; syLastT = 0; syDark = false;
    S.mode = 'screen'; ensureOn(); applyMode(true);
    const how = 'MediaStreamTrackProcessor' in window ? 'frame processor' : 'video fallback';
    log(`Screen sync started (${how}, ${syncTrack.label || 'screen'})`, 'ok');
    if (how === 'frame processor') runProcessor(); else runVideo();
    syncStepTimer = setInterval(() => step(), 66);            // keeps fades going when the screen is still
    let statTick = 0, statSends = 0;
    syncStatsTimer = setInterval(() => {
      $('syncSub').textContent = `Live · ${sySends} colour update${sySends === 1 ? '' : 's'} per second`;
      statSends += sySends; sySends = 0;
      if (++statTick % 5 === 0) { // a short progress note in the log every 5 s
        log(`sync: ${(statSends / 5).toFixed(1)} sends/s · now rgb(${(syLastOut || []).join(',')}) · ${document.hidden ? 'tab hidden' : 'tab visible'} · ${S.sync.mode}/${S.sync.region}`);
        statSends = 0;
      }
    }, 1000);
    renderSync();
  }

  function stopSync(reason) {
    if (!syncOn) return;
    syncOn = false;
    clearInterval(syncFrameTimer); clearInterval(syncStepTimer); clearInterval(syncStatsTimer);
    try { syncReader?.cancel(); } catch {}
    syncReader = null;
    syncStream?.getTracks().forEach(t => t.stop());
    syncStream = syncTrack = null;
    if (syncVideo) { syncVideo.srcObject = null; syncVideo = null; }
    log(`Screen sync stopped${reason ? ` (${reason})` : ''}`);
    if (S.mode === 'screen') { S.mode = 'color'; applyMode(false); }
    renderSync();
  }

  function renderSync() {
    $('syncCard').hidden = $('syncSettings').hidden = !canSync;
    $('syncUnsupported').hidden = canSync;
    const btn = $('btnSync');
    btn.innerHTML = syncOn ? '■&nbsp; Stop screen sync' : '▶&nbsp; Start screen sync';
    btn.classList.toggle('primary', !syncOn); btn.classList.toggle('stop', syncOn);
    $('syncHint').hidden = syncOn;
    if (!syncOn) {
      $('syncSub').textContent = 'The strip follows the colours on your screen.';
      sctx.fillStyle = '#000'; sctx.fillRect(0, 0, SW, SH);
    }
    const c = S.sync;
    [['syMode', c.mode], ['syRegion', c.region], ['syDark', c.dark]].forEach(([id, v]) =>
      document.querySelectorAll(`#${id} button`).forEach(b => b.classList.toggle('active', b.dataset.v === v)));
    $('regionBox').className = 'region-box ' + c.region;
    $('sySmooth').value = c.smooth; $('vSmooth').textContent = `(${c.smooth}%)`;
    $('sySat').value = c.sat; $('vSat').textContent = `(+${c.sat}%)`;
    $('syRate').value = c.rate; $('vRate').textContent = `(${c.rate})`;
  }

  $('btnSync').onclick = () => syncOn ? stopSync('stopped by you') : startSync();
  [['syMode', 'mode'], ['syRegion', 'region'], ['syDark', 'dark']].forEach(([id, key]) =>
    document.querySelectorAll(`#${id} button`).forEach(b => b.onclick = () => { S.sync[key] = b.dataset.v; save(); renderSync(); }));
  $('sySmooth').oninput = e => { S.sync.smooth = +e.target.value; save(); renderSync(); };
  $('sySat').oninput = e => { S.sync.sat = +e.target.value; save(); renderSync(); };
  $('syRate').oninput = e => { S.sync.rate = +e.target.value; save(); renderSync(); restartVideoTimer(); };

  // ================= Wire up =================
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
    S.tab = b.dataset.tab; save();
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach(t => t.hidden = t.id !== 'tab-' + S.tab);
    if (S.tab === 'color') drawWheel();
  });

  $('btnPower').onclick = () => setPower(!S.power);
  $('btnConnect').onclick = pickDevice;
  $('connChip').onclick = () => { if (!ch) pickDevice(); };

  $('bri').value = S.bri; $('briVal').textContent = S.bri + '%';
  $('bri').oninput = e => {
    S.bri = +e.target.value; $('briVal').textContent = S.bri + '%';
    if (S.mode === 'color' && S.power) output(currentRGB());
    if (S.mode === 'screen') { syLastOut = null; step(); }
    renderHero(); save();
  };

  $('fxSpeed').value = S.fxSpeed;
  $('fxSpeed').onchange = e => {
    S.fxSpeed = +e.target.value; save();
    if (S.mode === 'effect' && S.power) sendCmd(CMD.effect(S.effect, 11 - S.fxSpeed));
    renderHero();
  };

  $('btnFav').onclick = () => {
    const h = rgb2hex(currentRGB());
    if (!S.favs.includes(h)) { S.favs.push(h); save(); renderSwatches(); }
  };

  $('bName').oninput = e => { S.draft.name = e.target.value; save(); };
  document.querySelectorAll('#bMode button').forEach(b => b.onclick = () => { S.draft.mode = b.dataset.mode; draftChanged(); });
  $('bSpeed').oninput = e => { S.draft.speed = +e.target.value; draftChanged(); };
  $('bPreview').onclick = () => { S.mode = 'show'; S.showId = '__draft'; ensureOn(); applyMode(true); };
  $('bSave').onclick = () => {
    const d = draftShow();
    const show = { ...d, id: 'my-' + Date.now(), name: S.draft.name.trim() || `My show ${S.myShows.length + 1}`, colors: [...d.colors] };
    S.myShows.push(show);
    S.draft.name = '';
    renderBuilder(); renderShows();
    chooseShow(show.id);
    log(`Saved show “${show.name}”`);
  };

  $('btnCopyLog').onclick = async () => {
    try { await navigator.clipboard.writeText(logEl.innerText); $('btnCopyLog').textContent = 'Copied ✓'; }
    catch { $('btnCopyLog').textContent = 'Copy failed'; }
    setTimeout(() => $('btnCopyLog').textContent = 'Copy log', 2000);
  };
  $('btnForget').onclick = forgetDevice;

  // ================= Start =================
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('active', x.dataset.tab === S.tab));
  document.querySelectorAll('.tab').forEach(t => t.hidden = t.id !== 'tab-' + S.tab);
  if ((S.mode === 'show' && S.showId === '__draft') || S.mode === 'screen') S.mode = 'color';
  renderSwatches(); renderEffects(); renderShows(); renderBuilder(); renderSync();
  setGlow(currentRGB());
  render();
  requestAnimationFrame(drawWheel);

  log(`Glow ${VERSION} started · ${navigator.userAgent}`);
  // Some browsers (e.g. Bluefy) add Bluetooth a moment after the page loads, so wait up to 3 s.
  (async () => {
    for (let i = 0; i < 30 && !navigator.bluetooth; i++) await sleep(100);
    log(`Bluetooth available: ${!!navigator.bluetooth}`);
    if (!navigator.bluetooth) setConn('unsupported');
    else { setConn('off'); tryRemembered(); }
  })();
})();
