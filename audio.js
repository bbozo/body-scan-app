// Audio side: loading clips, the synthesized bell, live playback and PCM rendering.
import { BELL_SEC, finishTail } from './engine.js';

export const SR = 24000;
const cache = new Map();   // clip id -> Float32Array (mono, SR)
let decodeCtx = null;

function ctxForDecode() {
  if (!decodeCtx) decodeCtx = new OfflineAudioContext(1, SR, SR);
  return decodeCtx;
}

export async function loadClips(ids, onProgress) {
  let done = 0;
  const todo = ids.filter((id) => !cache.has(id));
  const total = todo.length;
  const worker = async (queue) => {
    while (queue.length) {
      const id = queue.shift();
      const res = await fetch(`clips/${id}.ogg`);
      if (!res.ok) throw new Error(`Missing clip ${id}`);
      const buf = await ctxForDecode().decodeAudioData(await res.arrayBuffer());
      cache.set(id, buf.getChannelData(0).slice());
      done++;
      onProgress && onProgress(done / total);
    }
  };
  const queue = [...todo];
  await Promise.all([worker(queue), worker(queue), worker(queue), worker(queue)]);
}

export function pcm(id) { return cache.get(id); }

// A soft singing-bowl style bell, synthesized (no sample needed).
let bellCache = null;
export function bell() {
  if (bellCache) return bellCache;
  const n = Math.round(BELL_SEC * SR);
  const out = new Float32Array(n);
  const partials = [[220, 1], [440 * 1.0, 0.5], [220 * 2.76, 0.35], [220 * 5.4, 0.12], [220 * 8.9, 0.05]];
  for (const [f, a] of partials) {
    const decay = 1.2 + 3.5 / (f / 220);
    const beat = f * 1.003;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const env = Math.min(1, t / 0.008) * Math.exp(-t / decay);
      out[i] += a * env * 0.5 * (Math.sin(2 * Math.PI * f * t) + Math.sin(2 * Math.PI * beat * t));
    }
  }
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  const g = 0.32 / peak;
  for (let i = 0; i < n; i++) out[i] *= g;
  return (bellCache = out);
}

// One second of digital silence as a WAV data URL (8 kHz, 16-bit mono).
function silentWav() {
  const n = 8000, b = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, str) => [...str].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); b.setUint32(16, 16, true);
  b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 8000, true); b.setUint32(28, 16000, true);
  b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
  let s = ''; const u = new Uint8Array(b.buffer); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return 'data:audio/wav;base64,' + btoa(s);
}

// ---------- Live playback ----------
// All clips are scheduled on the AudioContext timeline up front, so the
// session keeps going even when the page's timers are throttled.
export class Player {
  constructor(data, plan, onEnd) {
    this.data = data; this.plan = plan; this.onEnd = onEnd;
    // Borna's recording of the live app (2026-12-17) clicked every ~0.7 s, also during the
    // synthesized bell, so the clicks came from the playback path, not the clips. The old path was
    // a forced 24 kHz context (an extra resampler) feeding a MediaStream into an <audio> element (a
    // second clock). Now the context runs at the device's own rate and plays straight to the
    // speakers; clips stay 24 kHz buffers and Web Audio upsamples them.
    // ?route=stream brings the old path back for comparison.
    this.stream = new URLSearchParams(location.search).get('route') === 'stream';
    const opts = this.stream ? { sampleRate: SR, latencyHint: 'playback' } : { latencyHint: 'playback' };
    this.ctx = new (window.AudioContext || window.webkitAudioContext)(opts);
    this.sources = [];
    this.timeline = [];  // {at, end, ev}
    this.finished = false;
    if (this.stream) {
      this.dest = this.ctx.createMediaStreamDestination();
      this.el = new Audio();
      this.el.srcObject = this.dest.stream;
      this.out = this.dest;
    } else {
      // Sound goes straight to the speakers. A silent looping <audio> keeps the page a media
      // session (lock-screen controls, Android treating it as playback).
      this.out = this.ctx.destination;
      this.el = new Audio(silentWav());
      this.el.loop = true;
    }
  }

  buffer(f32) {
    const b = this.ctx.createBuffer(1, f32.length, SR);
    b.copyToChannel(f32, 0);
    return b;
  }

  play(f32, at) {
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer(f32);
    src.connect(this.out);
    src.start(at);
    this.sources.push({ src, at });
    return src;
  }

  async start() {
    await this.ctx.resume();
    try { await this.el.play(); } catch (e) { if (this.stream) this.out = this.ctx.destination; }
    const t0 = this.ctx.currentTime + 0.3;
    this.t0 = t0;
    if (this.plan.settings.bell) this.play(bell(), t0);
    for (const ev of this.plan.events) {
      this.play(pcm(ev.clip), t0 + ev.start);
      this.timeline.push({ at: t0 + ev.start, end: t0 + ev.start + ev.dur + ev.pauseAfter, ev });
    }
    this.endAt = t0 + this.plan.total;
    if (this.plan.settings.bell) this.play(bell(), this.endAt - BELL_SEC);
    this.tick = setInterval(() => this.ctx.currentTime > this.endAt + 0.5 && this.stop(true), 1000);
  }

  get elapsed() { return Math.max(0, this.ctx.currentTime - this.t0); }
  get total() { return this.endAt - this.t0; }

  current() {
    const now = this.ctx.currentTime;
    let cur = null;
    for (const x of this.timeline) { if (x.at <= now) cur = x; else break; }
    return cur ? cur.ev : this.timeline[0]?.ev;
  }

  pause() { if (!this.stream) this.el.pause(); return this.ctx.suspend(); }
  resume() { if (!this.stream) this.el.play().catch(() => {}); return this.ctx.resume(); }
  get paused() { return this.ctx.state === 'suspended'; }

  // Jump to bridge + metta + closing from wherever we are.
  finishNow() {
    if (this.finished) return;
    this.finished = true;
    const now = this.ctx.currentTime;
    for (const s of this.sources) if (s.at > now) { try { s.src.stop(); } catch (e) {} }
    const cur = this.current();
    const tail = finishTail(this.data, this.plan, cur && cur.pass_);
    // let the current clip finish speaking first
    const curT = this.timeline.find((x) => x.ev === cur);
    let start = now + 1.5;
    if (curT && curT.at + cur.dur > now) start = curT.at + cur.dur + 2;
    this.timeline = this.timeline.filter((x) => x.at <= now);
    for (const ev of tail) {
      this.play(pcm(ev.clip), start + ev.start);
      this.timeline.push({ at: start + ev.start, end: start + ev.start + ev.dur + ev.pauseAfter, ev });
    }
    const last = tail[tail.length - 1];
    this.endAt = start + last.start + last.dur + last.pauseAfter + (this.plan.settings.bell ? BELL_SEC : 0);
    if (this.plan.settings.bell) this.play(bell(), this.endAt - BELL_SEC);
  }

  stop(natural) {
    clearInterval(this.tick);
    for (const s of this.sources) { try { s.src.stop(); } catch (e) {} }
    this.el.pause();
    this.ctx.close();
    this.onEnd && this.onEnd(natural);
  }
}

// ---------- Rendering to PCM chunks (for export) ----------
// Yields Float32Array chunks of the whole session, in order, without holding it all in memory.
export function* renderChunks(plan, chunkSec = 10) {
  const total = Math.ceil(plan.total * SR);
  const chunk = Math.round(chunkSec * SR);
  // Place items: [startSample, f32]
  const items = [];
  const t0 = 0;
  if (plan.settings.bell) items.push([0, bell()]);
  for (const ev of plan.events) items.push([Math.round((t0 + ev.start) * SR), pcm(ev.clip)]);
  if (plan.settings.bell) items.push([total - bell().length, bell()]);
  items.sort((a, b) => a[0] - b[0]);
  let k = 0;
  for (let pos = 0; pos < total; pos += chunk) {
    const len = Math.min(chunk, total - pos);
    const out = new Float32Array(len);
    while (k < items.length && items[k][0] + items[k][1].length <= pos) k++;
    for (let j = k; j < items.length && items[j][0] < pos + len; j++) {
      const [s0, f] = items[j];
      const a = Math.max(pos, s0), b = Math.min(pos + len, s0 + f.length);
      for (let i = a; i < b; i++) out[i - pos] += f[i - s0];
    }
    yield out;
  }
}
