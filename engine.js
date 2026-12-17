// Turns the tagged script plus the listener's settings into a timeline of
// clips and silences. Pure functions, no audio here.

export const DEFAULTS = {
  pauseScale: 1,        // 0.5 .. 2
  detail: 'detailed',   // 'detailed' | 'simple'
  passes: 1,            // 1 .. 3
  reminders: 'normal',  // 'off' | 'rare' | 'normal' | 'often'
  breathMin: 4,         // 1 .. 10
  target: 0,            // minutes, 0 = off
  bell: true,
};

const REGION_LABEL = {
  'left leg': 'Left foot and leg', 'right leg': 'Right foot and leg', torso: 'Torso',
  arms: 'Arms and hands', head: 'Neck, face and head',
};
const SIMPLE_EVERY = { off: Infinity, rare: 8, normal: 4, often: 2 };
export const BELL_SEC = 7;
const GAP_AFTER_BELL = 4;

// Opening and closing pauses react half as strongly as the body pauses.
const soft = (scale) => 1 + (scale - 1) / 2;

function pool(data) {
  let i = 0;
  return () => data.reminders[i++ % data.reminders.length];
}

// Build the ordered list of spoken items (before timing).
function sequence(data, s, nextReminder) {
  const items = [];
  const push = (step, extra) => items.push({ ...step, ...extra });
  const steps = data.steps;

  // Opening
  let breath = false;
  for (const st of steps.filter((x) => x.sec === 'opening')) {
    if (st.text.startsWith('First, settle')) breath = true;
    const step = st.kind === 'duration' ? data.opening[0] : st;
    push(step, { sec: 'opening', chapter: items.length ? null : 'Opening', breath, scale: 'soft' });
  }

  for (let p = 1; p <= s.passes; p++) {
    for (const dir of ['up', 'down']) {
      const body = steps.filter((x) => x.sec === dir && x.pass_ === p);
      const label = (r) => `${s.passes > 1 ? `Pass ${p} ${dir}` : (dir === "up" ? "Up" : "Down")}: ${REGION_LABEL[r] || r}`;
      if (s.detail === 'simple') {
        const intro = body.find((x) => x.kind === 'intro');
        push(intro, { chapter: s.passes > 1 ? `Pass ${p} ${dir}` : (dir === 'up' ? 'Up the body' : 'Down the body'), scale: 'body' });
        const lines = dir === 'up' ? data.simple.up : data.simple.down;
        const every = SIMPLE_EVERY[s.reminders];
        lines.forEach((ln, j) => {
          push(ln, { sec: dir, pass_: p, scale: 'body', kind: 'instruction' });
          if ((j + 1) % every === 0 && j < lines.length - 1) {
            push(nextReminder(), { sec: dir, pass_: p, kind: 'reminder', scale: 'body' });
          }
        });
      } else {
        let lastRegion = null;
        body.forEach((st) => {
          if (st.kind === 'reminder') {
            if (s.reminders === 'off') return;
            if (s.reminders === 'rare' && st.prio !== 1) return;
          }
          const newRegion = st.region !== lastRegion;
          if (newRegion && lastRegion && s.reminders === 'often') {
            const prev = items[items.length - 1];
            if (prev && prev.kind !== 'reminder') {
              push(nextReminder(), { sec: dir, pass_: p, kind: 'reminder', scale: 'body' });
            }
          }
          push(st, { chapter: newRegion ? label(st.region) : null, scale: 'body' });
          lastRegion = st.region;
        });
      }
    }
    steps.filter((x) => x.sec === 'metta' && x.pass_ === p).forEach((st, j) =>
      push(st, { chapter: j === 0 ? (s.passes > 1 ? `Metta, pass ${p}` : 'Metta') : null, scale: 'soft' }));
  }

  steps.filter((x) => x.sec === 'closing').forEach((st, j) =>
    push(st, { chapter: j === 0 ? 'Closing' : null, scale: 'soft' }));
  return items;
}

// Assign pause lengths and start times.
function time(items, s, bell) {
  const scale = s.pauseScale;
  // Breath section: stretch its pauses so the whole opening lasts breathMin.
  const opening = items.filter((x) => x.sec === 'opening');
  const fixed = opening.reduce((a, x) => a + x.dur + (x.breath ? 0 : x.pause * soft(scale)), 0);
  const breathPauses = opening.filter((x) => x.breath).reduce((a, x) => a + x.pause, 0);
  const breathK = Math.max(0.15, (s.breathMin * 60 - fixed) / breathPauses);

  let t = bell ? BELL_SEC * 0.4 + GAP_AFTER_BELL : 1;
  const events = [];
  for (const it of items) {
    let pause;
    if (it.sec === 'opening' && it.breath) pause = it.pause * breathK;
    else if (it.scale === 'soft') pause = it.pause * soft(scale);
    else pause = it.pause * scale;
    pause = Math.max(it.kind === 'reminder' ? 4 : 3, pause);
    events.push({ ...it, start: t, pauseAfter: pause });
    t += it.dur + pause;
  }
  return { events, total: t + (bell ? BELL_SEC : 0) };
}

export function build(data, settings) {
  const s = { ...DEFAULTS, ...settings };
  if (s.target > 0) s.pauseScale = solveScale(data, s);
  const items = sequence(data, s, pool(data));
  const { events, total } = time(items, s, s.bell);
  return { settings: s, events, total, missing: events.filter((e) => e.ready === false).length };
}

function totalFor(data, s, scale) {
  const items = sequence(data, { ...s, pauseScale: scale }, pool(data));
  return time(items, { ...s, pauseScale: scale }, s.bell).total;
}

export function solveScale(data, s) {
  const want = s.target * 60;
  let lo = 0.25, hi = 3;
  if (totalFor(data, s, lo) >= want) return lo;
  if (totalFor(data, s, hi) <= want) return hi;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (totalFor(data, s, mid) > want) hi = mid; else lo = mid;
  }
  return Math.round(lo * 100) / 100;
}

// Events for "Finish now": bridge, then the metta of the current pass, then closing.
export function finishTail(data, plan, fromPass) {
  const s = plan.settings;
  const p = Math.min(Math.max(fromPass || 1, 1), 3);
  const items = [
    ...data.bridge.map((b) => ({ ...b, sec: 'bridge', scale: 'soft', chapter: 'Finishing' })),
    ...data.steps.filter((x) => x.sec === 'metta' && x.pass_ === p).map((x, j) => ({ ...x, scale: 'soft', chapter: j ? null : 'Metta' })),
    ...data.steps.filter((x) => x.sec === 'closing').map((x, j) => ({ ...x, scale: 'soft', chapter: j ? null : 'Closing' })),
  ];
  let t = 0;
  return items.map((it) => {
    const pause = Math.max(3, it.pause * soft(s.pauseScale));
    const e = { ...it, start: t, pauseAfter: pause };
    t += it.dur + pause;
    return e;
  });
}

export function chapters(plan) {
  return plan.events.filter((e) => e.chapter).map((e) => ({ t: e.chapter === 'Opening' ? 0 : e.start, label: e.chapter }));
}

export function fmt(sec, withHours) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const mm = String(m).padStart(h || withHours ? 2 : 1, '0'), ss = String(x).padStart(2, '0');
  return h || withHours ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function chaptersText(plan) {
  const long = plan.total >= 3600;
  return chapters(plan).map((c) => `${fmt(c.t, long)} ${c.label}`).join('\n');
}

export function clipsNeeded(events) {
  return [...new Set(events.map((e) => e.clip))];
}
