// Wake word detection that stays inside the browser: microphone -> AudioWorklet -> Vosk (WASM) in a worker.
// Audio is only handed to that worker; this file makes no network requests of its own.
const WORKER = '/wake/vosk-worker-0.0.8.js';
const MODEL = '/wake/vosk-model-small-ja-0.22.tar.gz';
export const WAKE_WORD = 'たつた';
// "たつた" is not a word of the model; these are the entries that are read that way. "立っ た" and "たった" are
// decoys that take similar-sounding speech away from them, and [unk] absorbs the rest.
export const GRAMMAR = ['竜田', '龍田', '立田', '辰田', '達田', 'たつ た', 'たつた', 'タツタ', '立っ た', 'たった', '[unk]'];
// Spelling variants are folded together before matching: NFKC, katakana -> hiragana, no spaces.
const VARIANTS = ['竜田', '龍田', '立田', '辰田', '達田', 'たつた'];
const MIN_CONFIDENCE = 0.3;   // average over the words; grammar results are often scored low

export function normalize(text) {
  return String(text ?? '').normalize('NFKC').replaceAll('[unk]', ' ').replaceAll(/\s+/g, '')
    .replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

// Partial hypotheses carry no confidence: the text alone decides.
export function isWakeText(text) {
  const t = normalize(text);
  return VARIANTS.some(v => t.includes(v));
}

// A final result counts when the (grammar-limited) text contains the wake word and it was heard confidently enough.
export function isWake(result) {
  if (!isWakeText(result?.text)) return false;
  const words = (result.result ?? []).filter(word => isWakeText(word.word));
  const known = words.length ? words : (result.result ?? []);
  if (!known.length) return true;
  return known.reduce((sum, word) => sum + (word.conf ?? 1), 0) / known.length >= MIN_CONFIDENCE;
}

const MIC_ERRORS = {
  NotAllowedError: 'マイクの使用が許可されていません。ブラウザの設定で許可してください。',
  SecurityError: 'マイクの使用が許可されていません。ブラウザの設定で許可してください。',
  NotFoundError: 'マイクが見つかりません。',
  NotReadableError: 'マイクを使えません。他のアプリが使用していないか確認してください。',
};

export function createWakeEngine(env = globalThis, { loadTimeout = 300_000 } = {}) {
  let context, stream, source, capture, worker, recognizer = '', sequence = 0, count = 0, closed = false;
  let onWake = () => {}, onFail = () => {}, onDebug = () => {}, loading, level = 0, lastDebug = 0;

  const stopTracks = media => { for (const track of media?.getTracks() ?? []) track.stop(); };

  async function microphone() {
    try {
      return await env.navigator.mediaDevices.getUserMedia({
        video: false, audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      throw Error(MIC_ERRORS[error.name] ?? `マイクを開始できません（${error.name || error.message}）`);
    }
  }

  // Called directly from the button press: iOS starts an AudioContext only from a user action.
  async function open() {
    context = new (env.AudioContext || env.webkitAudioContext)();
    context.resume?.()?.catch?.(() => {});
    const media = await microphone();
    if (closed) return stopTracks(media);
    stream = media;
    await context.audioWorklet.addModule('/wake-audio.js');
  }

  function received({ data }) {
    if (!data) return;   // the worker answers "create" with an empty message
    if (data.event === 'load') return data.result ? loading?.resolve() : loading?.reject(Error('認識モデルを読み込めませんでした。'));
    if (data.event === 'error') {
      if (loading) return loading.reject(Error('認識モデルを読み込めませんでした。' + data.error));
      if (data.recognizerId === recognizer && recognizer) onFail('ウェイクワードの認識でエラーが起きました。' + data.error);
      return;
    }
    // Results of a recognizer that has been removed must not wake anything.
    if (!recognizer || data.recognizerId !== recognizer) return;
    if (data.event === 'result') {
      const text = data.result?.text ?? '';
      const hit = isWake(data.result);
      if (text) onDebug({ kind: 'result', text, hit, level });
      if (hit) onWake();
    } else if (data.event === 'partialresult') {
      const text = data.result?.partial ?? '';
      const hit = isWakeText(text);
      const now = Date.now();
      if (text || now - lastDebug > 250) { lastDebug = now; onDebug({ kind: 'partial', text, hit, level }); }
      if (hit) onWake();
    }
  }

  function load() {
    return new Promise((resolve, reject) => {
      const timer = env.setTimeout(() => loading?.reject(Error('認識モデルの読み込みが時間切れになりました。')), loadTimeout);
      const settle = done => value => { env.clearTimeout(timer); loading = undefined; done(value); };
      loading = { resolve: settle(resolve), reject: settle(reject) };
      worker = new env.Worker(WORKER);
      worker.onmessage = received;
      worker.onerror = () => {
        if (loading) loading.reject(Error('認識の処理を開始できませんでした。'));
        else onFail('ウェイクワードの認識が停止しました。');
      };
      worker.postMessage({ action: 'set', key: 'logLevel', value: -1 });
      worker.postMessage({ action: 'load', modelUrl: MODEL });
    });
  }

  // Releases the microphone but keeps the loaded model.
  function pause() {
    sequence++;
    if (capture) { capture.port.onmessage = null; capture.disconnect(); capture = undefined; }
    source?.disconnect(); source = undefined;
    stopTracks(stream); stream = undefined;
    if (recognizer) worker?.postMessage({ action: 'remove', recognizerId: recognizer });
    recognizer = '';
  }

  async function listen(wake, fail, debug = () => {}) {
    onWake = wake; onFail = fail; onDebug = debug;
    const mine = ++sequence;
    if (!stream) {
      const media = await microphone();
      if (mine !== sequence || closed) return stopTracks(media);   // turned off while the microphone was opening
      stream = media;
    }
    await context.resume?.();
    if (mine !== sequence || closed) return;
    for (const track of stream.getTracks()) track.onended = () => { if (mine === sequence) onFail('マイクが切断されました。'); };
    const id = 'wake-' + (++count);
    recognizer = id;
    worker.postMessage({ action: 'create', recognizerId: id, sampleRate: context.sampleRate, grammar: JSON.stringify(GRAMMAR) });
    worker.postMessage({ action: 'set', recognizerId: id, key: 'words', value: true });
    source = context.createMediaStreamSource(stream);
    capture = new env.AudioWorkletNode(context, 'wake-capture');
    capture.port.onmessage = ({ data }) => {
      let peak = 0;
      for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
      level = Math.min(1, peak / 0x8000);
      worker.postMessage({ action: 'audioChunk', recognizerId: id, data, sampleRate: context.sampleRate }, [data.buffer]);
    };
    source.connect(capture);
    capture.connect(context.destination);
  }

  function close() {
    if (closed) return;
    pause();
    closed = true;
    loading?.reject(Error('中止しました。'));
    worker?.terminate(); worker = undefined;
    context?.close?.()?.catch?.(() => {});
  }

  return { open, load, listen, pause, close };
}
