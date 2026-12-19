import { DEFAULTS, REMINDER_STOPS, reminderMin, build, fmt, chaptersText, clipsNeeded } from './engine.js';
import { loadClips, Player, renderChunks, SR } from './audio.js';

const $ = (id) => document.getElementById(id);
const KEY = 'bodyscan.settings', PKEY = 'bodyscan.presets';
const BUILTIN = [
  { name: 'Morning 20', s: { target: 20, detail: 'simple', passes: 1, reminders: 6, breathMin: 2 } },
  { name: 'Classic hour', s: { target: 0, pauseScale: 1, detail: 'detailed', passes: 1, reminders: 6, breathMin: 4 } },
  { name: 'Long sitting', s: { target: 0, pauseScale: 1, detail: 'detailed', passes: 2, reminders: 12, breathMin: 5 } },
];

let data, settings, plan, player;

async function init() {
  data = await (await fetch('session.json')).json();
  settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  bind();
  renderPresets();
  update();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

function bind() {
  $('pauseScale').addEventListener('input', (e) => { settings.pauseScale = +e.target.value; settings.target = 0; update(); });
  $('reminders').addEventListener('input', (e) => { settings.reminders = REMINDER_STOPS[+e.target.value]; update(); });
  $('breathMin').addEventListener('input', (e) => { settings.breathMin = +e.target.value; update(); });
  $('target').addEventListener('change', (e) => { settings.target = +e.target.value; update(); });
  $('bell').addEventListener('change', (e) => { settings.bell = e.target.checked; update(); });
  document.querySelectorAll('.settings .seg').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const k = seg.dataset.key;
    settings[k] = k === 'passes' ? +b.value : b.value;
    update();
  }));
  $('begin').addEventListener('click', begin);
  $('exportBtn').addEventListener('click', openExport);
  $('savePreset').addEventListener('click', savePreset);
  $('pauseBtn').addEventListener('click', togglePause);
  $('stopBtn').addEventListener('click', () => player && player.stop(false));
  holdButton($('finishBtn'), 900, () => { player && player.finishNow(); $('finishBtn').textContent = 'Finishing…'; $('finishBtn').disabled = true; });
  $('quality').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    $('quality').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('exportGo').addEventListener('click', doExport);
}

function update() {
  plan = build(data, settings);
  localStorage.setItem(KEY, JSON.stringify(settings));
  const s = plan.settings;
  $('total').textContent = `${Math.round(plan.total / 60)} min`;
  $('pauseScale').value = s.pauseScale;
  $('pauseOut').textContent = `${s.pauseScale.toFixed(2)}×`;
  $('pauseRow').style.opacity = settings.target ? 0.5 : 1;
  const rem = reminderMin(s.reminders);
  const stop = REMINDER_STOPS.reduce((b, m, i) => (Math.abs(m - rem) < Math.abs(REMINDER_STOPS[b] - rem) ? i : b), 0);
  $('reminders').value = stop;
  $('remindersOut').textContent = rem ? `every ~${rem} min` : "off";
  $('breathMin').value = s.breathMin;
  $('breathOut').textContent = `${s.breathMin} min`;
  $('target').value = String(settings.target || 0);
  $('bell').checked = s.bell;
  document.querySelectorAll('.settings .seg').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(s[seg.dataset.key]) === b.value));
  });
  let note = '';
  if (settings.target) {
    const off = Math.round(plan.total / 60) - settings.target;
    if (off > 1) note = `Shortest possible with these settings is ${Math.round(plan.total / 60)} min. Try less body detail or fewer passes.`;
    else if (off < -1) note = `Longest possible with these settings is ${Math.round(plan.total / 60)} min. Try more passes.`;
    else note = `Pauses set to ${s.pauseScale.toFixed(2)}× to fit.`;
  }
  if (plan.missing) note += `${note ? ' ' : ''}${plan.missing} lines are still being recorded; this setting can't play yet.`;
  $('note').textContent = note;
  $('begin').disabled = $('exportBtn').disabled = plan.missing > 0;
  drawShape();
}

function drawShape() {
  const colors = { opening: '#3a4350', up: '#6d5f45', down: '#4f5d52', metta: '#7a5a63', closing: '#3a4350' };
  const el = $('shape'); el.innerHTML = '';
  const ev = plan.events; let i = 0;
  while (i < ev.length) {
    const sec = ev[i].sec; let j = i; while (j < ev.length && ev[j].sec === sec) j++;
    const start = ev[i].start, end = j < ev.length ? ev[j].start : plan.total;
    const d = document.createElement('div');
    d.style.flex = String(end - start); d.style.background = colors[sec] || '#333'; d.title = sec;
    el.appendChild(d); i = j;
  }
}

function renderPresets() {
  const user = JSON.parse(localStorage.getItem(PKEY) || '[]');
  const el = $('presets'); el.innerHTML = '';
  [...BUILTIN, ...user].forEach((p, idx) => {
    const b = document.createElement('button');
    b.textContent = p.name;
    b.onclick = (e) => {
      if (e.target.classList.contains('x')) {
        const u = JSON.parse(localStorage.getItem(PKEY) || '[]').filter((x) => x.name !== p.name);
        localStorage.setItem(PKEY, JSON.stringify(u)); renderPresets(); return;
      }
      settings = { ...DEFAULTS, ...p.s }; update();
    };
    if (idx >= BUILTIN.length) { const x = document.createElement('span'); x.className = 'x'; x.textContent = '×'; b.appendChild(x); }
    el.appendChild(b);
  });
}

function savePreset() {
  const name = prompt('Name this preset', `${Math.round(plan.total / 60)} min ${settings.detail}`);
  if (!name) return;
  const user = JSON.parse(localStorage.getItem(PKEY) || '[]').filter((x) => x.name !== name);
  user.push({ name, s: { ...settings } });
  localStorage.setItem(PKEY, JSON.stringify(user));
  renderPresets();
}

async function prepare(events, label) {
  const tail = ['bridge', 'metta', 'closing'];
  const extra = [...data.bridge, ...data.steps.filter((x) => tail.includes(x.sec))].map((x) => x.clip);
  await loadClips([...clipsNeeded(events), ...extra], (p) => { $('status').textContent = `${label} ${Math.round(p * 100)}%`; });
  $('status').textContent = '';
}

async function begin() {
  $('begin').disabled = true;
  try {
    await prepare(plan.events, 'Loading');
  } catch (e) { $('status').textContent = e.message; $('begin').disabled = false; return; }
  player = new Player(data, plan, endSitting);
  $('setup').classList.add('hidden'); $('sitting').classList.remove('hidden');
  $('finishBtn').disabled = false; $('finishBtn').textContent = 'Hold to finish now';
  await player.start();
  mediaSession();
  wakeLock();
  loop();
}

function loop() {
  if (!player) return;
  const ev = player.current();
  $('where').textContent = ev ? label(ev) : '';
  $('elapsed').textContent = fmt(player.elapsed);
  $('remaining').textContent = fmt(player.total - player.elapsed);
  setTimeout(loop, 1000);
}

function label(ev) {
  const names = { opening: 'Opening and breath', metta: 'Metta', closing: 'Closing', bridge: 'Finishing' };
  if (names[ev.sec]) return names[ev.sec];
  const dir = ev.sec === 'up' ? 'up' : 'down';
  const region = ev.region ? `, ${ev.region}` : '';
  return `Pass ${ev.pass_} ${dir}${region}`;
}

function endSitting() {
  player = null;
  $('sitting').classList.add('hidden'); $('setup').classList.remove('hidden');
  $('begin').disabled = false;
  if (window._wake) { window._wake.release().catch(() => {}); window._wake = null; }
}

async function togglePause() {
  if (!player) return;
  if (player.paused) { await player.resume(); $('pauseBtn').textContent = 'Pause'; }
  else { await player.pause(); $('pauseBtn').textContent = 'Resume'; }
}

function holdButton(btn, ms, fn) {
  let t0 = 0, raf = 0;
  const step = () => {
    const p = Math.min(1, (performance.now() - t0) / ms);
    btn.style.setProperty('--p', `${p * 100}%`);
    if (p >= 1) { cancel(); fn(); } else raf = requestAnimationFrame(step);
  };
  const cancel = () => { cancelAnimationFrame(raf); btn.style.setProperty('--p', '0%'); };
  btn.addEventListener('pointerdown', () => { t0 = performance.now(); raf = requestAnimationFrame(step); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((e) => btn.addEventListener(e, cancel));
}

function mediaSession() {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Body scan', artist: `${Math.round(plan.total / 60)} min` });
  navigator.mediaSession.setActionHandler('pause', () => togglePause());
  navigator.mediaSession.setActionHandler('play', () => togglePause());
}

async function wakeLock() {
  // Keep the screen from locking only while the page is visible; audio continues either way.
  try { window._wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}

// ---------- Export ----------
function fileName() {
  const s = plan.settings;
  return `Body scan ${Math.round(plan.total / 60)} min, ${s.detail}, ${s.passes} pass${s.passes > 1 ? 'es' : ''}.mp3`;
}

function openExport() {
  $('exportSummary').textContent = `${fileName()} (${fmt(plan.total, plan.total >= 3600)})`;
  $('exportOut').innerHTML = ''; $('exportProg').hidden = true;
  $('exportDlg').showModal();
}

async function doExport() {
  const kbps = +$('quality').querySelector('.on').value;
  $('exportGo').disabled = true;
  const prog = $('exportProg'); prog.hidden = false; prog.value = 0;
  try {
    await prepare(plan.events, 'Loading');
    const worker = new Worker('mp3-worker.js');
    worker.postMessage({ type: 'start', sampleRate: SR, kbps });
    const total = Math.ceil(plan.total / 10);
    let n = 0;
    const blob = await new Promise((resolve) => {
      const it = renderChunks(plan, 10);
      const next = () => {
        const r = it.next();
        if (r.done) { worker.postMessage({ type: 'end' }); return; }
        worker.postMessage({ type: 'chunk', pcm: r.value }, [r.value.buffer]);
      };
      worker.onmessage = (e) => {
        if (e.data.type === 'ack') { n++; prog.value = n / total; next(); }
        else if (e.data.type === 'done') resolve(e.data.blob);
      };
      next();
    });
    worker.terminate();
    const url = URL.createObjectURL(blob);
    const mb = (blob.size / 1048576).toFixed(1);
    $('exportOut').innerHTML = `<a href="${url}" download="${fileName()}">Download ${fileName()} (${mb} MB)</a>
      <p>Chapters for the YouTube description:</p><textarea readonly>${chaptersText(plan)}</textarea>`;
  } catch (e) {
    $('exportOut').textContent = `Export failed: ${e.message}`;
  }
  $('exportGo').disabled = false;
}

init();
