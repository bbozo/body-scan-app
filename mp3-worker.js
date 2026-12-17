// Encodes PCM chunks to MP3 off the main thread.
importScripts('lame.min.js');
let enc = null, parts = [];
const toI16 = (f) => {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) { const v = Math.max(-1, Math.min(1, f[i])); o[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
  return o;
};
onmessage = (e) => {
  const m = e.data;
  if (m.type === 'start') { enc = new lamejs.Mp3Encoder(1, m.sampleRate, m.kbps); parts = []; }
  else if (m.type === 'chunk') {
    const i16 = toI16(m.pcm);
    for (let i = 0; i < i16.length; i += 1152 * 20) {
      const b = enc.encodeBuffer(i16.subarray(i, i + 1152 * 20));
      if (b.length) parts.push(new Uint8Array(b));
    }
    postMessage({ type: 'ack' });
  } else if (m.type === 'end') {
    const b = enc.flush(); if (b.length) parts.push(new Uint8Array(b));
    postMessage({ type: 'done', blob: new Blob(parts, { type: 'audio/mpeg' }) });
  }
};
