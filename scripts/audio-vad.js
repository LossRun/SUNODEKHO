let isListening = false, isSpeaking = false, cooldownUntil = 0;
let audioCtx = null, micStream = null, procNode = null;
let ringFrames = [], activeFrames = [], speechActive = false, silenceStart = 0;
let ttsQueue = [], ttsActive = false, pendingHooks = null;

const LANG_BCP47 = {
  hi: 'hi-IN', en: 'en-IN', bn: 'bn-IN', mr: 'mr-IN', te: 'te-IN',
  ta: 'ta-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', pa: 'pa-IN',
  or: 'or-IN', as: 'as-IN', ur: 'ur-IN', mai: 'hi-IN', bho: 'hi-IN'
};

export const getBcp47 = (c) => LANG_BCP47[c] || 'hi-IN';
export const isAssistantSpeaking = () => isSpeaking || ttsActive || ttsQueue.length > 0;
export const isAudioContextSuspended = () => !audioCtx || audioCtx.state === 'suspended';

export async function resumeAudioIfNeeded() {
  if (!isListening && pendingHooks) {
    await startAlwaysOnListener(pendingHooks);
    return;
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => {});
  }
}

export function stopSpeaking(onStateChange) {
  ttsQueue = [];
  ttsActive = false;
  isSpeaking = false;
  cooldownUntil = performance.now() + 400;
  if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (_) {} }
  if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted');
}

function cleanTts(raw) {
  return String(raw || '')
    .replace(/\[SAVE_ITEM:[^\]]+\]|\[OPEN_CAMERA\]/g, '')
    .replace(/\$\$[\s\S]+?\$\$|\$[^\n$]+?\$/g, ' formula ')
    .replace(/\|/g, ' , ').replace(/[*#_`~>-]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function enqueueSpeechSentence(sentence, profile = {}, onStateChange = null) {
  const clean = cleanTts(sentence);
  if (!clean || !window.speechSynthesis) return;
  ttsQueue.push({ text: clean, profile, onStateChange });
  pumpTtsQueue();
}

function pumpTtsQueue() {
  if (ttsActive || !ttsQueue.length) return;
  const item = ttsQueue.shift();
  ttsActive = true;
  isSpeaking = true;
  if (typeof item.onStateChange === 'function') item.onStateChange('speaking');

  const u = new SpeechSynthesisUtterance(item.text);
  const lang = getBcp47(item.profile.languageCode);
  u.lang = lang;
  u.rate = item.profile.ageGroup === '60+' ? 0.96 : 1.05;
  const voices = window.speechSynthesis.getVoices();
  const v = voices.find((x) => x.lang.toLowerCase().startsWith(lang.toLowerCase()) && /india|swara|lekha|heera|neural/i.test(x.name)) ||
            voices.find((x) => x.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()));
  if (v) u.voice = v;

  const next = () => {
    ttsActive = false;
    if (ttsQueue.length) pumpTtsQueue();
    else {
      isSpeaking = false;
      cooldownUntil = performance.now() + 550;
      if (typeof item.onStateChange === 'function') item.onStateChange(isListening ? 'listening' : 'muted');
    }
  };
  u.onend = next;
  u.onerror = next;
  window.speechSynthesis.speak(u);
}

function encodeWav16k(floatChunks, inputRate) {
  let totalLen = 0;
  for (const c of floatChunks) totalLen += c.length;
  const merged = new Float32Array(totalLen);
  let off = 0;
  for (const c of floatChunks) { merged.set(c, off); off += c.length; }

  const ratio = inputRate / 16000;
  const outLen = Math.floor(merged.length / ratio);
  const buf = new ArrayBuffer(44 + outLen * 2);
  const view = new DataView(buf);
  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };

  writeStr(0, 'RIFF'); view.setUint32(4, 36 + outLen * 2, true); writeStr(8, 'WAVE');
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeStr(36, 'data'); view.setUint32(40, outLen * 2, true);

  let peak = 0.01;
  for (let i = 0; i < merged.length; i++) { const a = Math.abs(merged[i]); if (a > peak) peak = a; }
  const gain = Math.min(4.5, 0.85 / peak);
  let pos = 44;
  for (let i = 0; i < outLen; i++) {
    const s = Math.max(-1, Math.min(1, merged[Math.floor(i * ratio)] * gain));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export async function startAlwaysOnListener(hooks) {
  pendingHooks = hooks;
  const { getProfile, onTranscript, onStateChange } = hooks;

  const armOnFirstGesture = () => {
    ['pointerdown', 'touchstart', 'click'].forEach((evt) =>
      window.removeEventListener(evt, armOnFirstGesture)
    );
    startAlwaysOnListener(hooks);
  };

  if (isListening && audioCtx) {
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    if (typeof onStateChange === 'function') onStateChange('listening');
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }
    if (audioCtx.state === 'suspended') {
      // Browser blocked autoplay before user touch — arm on very first tap
      ['pointerdown', 'touchstart', 'click'].forEach((evt) =>
        window.addEventListener(evt, armOnFirstGesture, { once: true, passive: true })
      );
      if (typeof onStateChange === 'function') onStateChange('muted');
      return;
    }

    isListening = true;
    if (typeof onStateChange === 'function') onStateChange('listening');

    const src = audioCtx.createMediaStreamSource(micStream);
    procNode = audioCtx.createScriptProcessor(2048, 1, 1);
    const rate = audioCtx.sampleRate;
    const RMS_THRESHOLD = 0.013;

    procNode.onaudioprocess = (e) => {
      if (!isListening || !audioCtx || audioCtx.state === 'suspended') return;
      if (isAssistantSpeaking() || performance.now() < cooldownUntil) {
        speechActive = false; activeFrames = []; ringFrames = [];
        return;
      }

      const frame = new Float32Array(e.inputBuffer.getChannelData(0));
      let sq = 0;
      for (let i = 0; i < frame.length; i++) sq += frame[i] * frame[i];
      const rms = Math.sqrt(sq / frame.length);
      const now = performance.now();

      if (rms > RMS_THRESHOLD) {
        if (!speechActive) {
          speechActive = true;
          activeFrames = [...ringFrames];
          ringFrames = [];
          if (typeof onStateChange === 'function') onStateChange('hearing');
        }
        activeFrames.push(frame);
        silenceStart = 0;
      } else if (speechActive) {
        activeFrames.push(frame);
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > 600) {
          speechActive = false;
          silenceStart = 0;
          if (typeof onStateChange === 'function') onStateChange('listening');
          const captured = [...activeFrames];
          activeFrames = [];
          if (captured.length >= 9) {
            transcribeWav(encodeWav16k(captured, rate), getProfile(), onTranscript);
          }
        }
      } else {
        ringFrames.push(frame);
        if (ringFrames.length > 14) ringFrames.shift();
      }
    };

    src.connect(procNode);
    procNode.connect(audioCtx.destination);
  } catch (_) {
    isListening = false;
    ['pointerdown', 'touchstart', 'click'].forEach((evt) =>
      window.addEventListener(evt, armOnFirstGesture, { once: true, passive: true })
    );
    if (typeof onStateChange === 'function') onStateChange('muted');
  }
}

export function stopAlwaysOnListener(onStateChange) {
  isListening = false; speechActive = false;
  if (procNode) { try { procNode.disconnect(); } catch (_) {} procNode = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (typeof onStateChange === 'function') onStateChange('muted');
}

async function transcribeWav(wavBlob, profile, onTranscript) {
  try {
    const b64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onloadend = () => res(String(r.result).split(',')[1] || '');
      r.onerror = rej;
      r.readAsDataURL(wavBlob);
    });
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'stt', audioBase64: b64, language: profile.languageCode || 'hi' })
    });
    const data = await resp.json();
    const text = (data.text || '').trim();
    if (text && text.length > 1 && typeof onTranscript === 'function') onTranscript(text);
  } catch (_) {}
}
