// Voice activity for barge-in: while Tatsuta is speaking, the microphone is watched for the user's voice.
// The speech recognizer is not used here (it would hear Tatsuta's own voice), only the loudness of an echo-cancelled stream.
export const VAD = { floorMin: 0.012, ratio: 3.2, absolute: 0.035, holdMs: 280, quietMs: 120, floorMs: 400 };

// Pure state machine: feed(level, nowMs) returns true once, when the voice has stayed clearly above the noise floor
// (the residual echo of our own speaker counts as floor) for holdMs.
export function createVad(options = {}) {
  const o = { ...VAD, ...options };
  let floor = null, since = null, quietSince = null, started = null, fired = false;
  return {
    get floor() { return floor ?? 0; },
    feed(level, now) {
      started ??= now;
      const threshold = Math.max(o.absolute, (floor ?? o.floorMin) * o.ratio);
      if (now - started < o.floorMs) {   // learn the floor first (echo and room noise)
        floor = Math.max(o.floorMin, floor === null ? level : floor * 0.7 + level * 0.3);
        return false;
      }
      if (level > threshold) {
        quietSince = null;
        since ??= now;
        if (!fired && now - since >= o.holdMs) { fired = true; return true; }
      } else {
        quietSince ??= now;
        if (now - quietSince >= o.quietMs) since = null;   // a click or a cough is not a voice
        floor = Math.max(o.floorMin, floor * 0.95 + level * 0.05);
      }
      return false;
    },
  };
}

// Opens the microphone with echo cancellation and calls onVoice() once when the user starts talking. close() releases it.
export async function openBargeIn({ onVoice, env = globalThis, interval = 40, now = () => Date.now() }) {
  const media = env.navigator?.mediaDevices;
  const stream = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
  const Context = env.AudioContext || env.webkitAudioContext;
  let context, timer, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    for (const track of stream.getTracks()) track.stop();
    context?.close?.().catch?.(() => {});
  };
  try {
    context = new Context();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const data = new Float32Array(analyser.fftSize);
    const vad = createVad();
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      if (vad.feed(Math.sqrt(sum / data.length), now())) { close(); onVoice(); }
    }, interval);
  } catch (error) { close(); throw error; }
  return { close };
}
