let isListening = false, isSpeaking = false, cooldownUntil = 0, lastSpokenText = '';
let audioCtx = null, analyser = null, micStream = null, vadLoopId = null;
let currentRec = null, standbyRec = null, speechActive = false, silenceStart = 0;

const LANG_BCP47 = {
  hi: 'hi-IN', en: 'en-IN', bn: 'bn-IN', mr: 'mr-IN', te: 'te-IN',
  ta: 'ta-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', pa: 'pa-IN',
  or: 'or-IN', as: 'as-IN', ur: 'ur-IN', mai: 'hi-IN', bho: 'hi-IN'
};

export const getBcp47 = (code) => LANG_BCP47[code] || 'hi-IN';
export const isAssistantSpeaking = () => isSpeaking;

export function stopSpeaking(onStateChange) {
  if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (_) {} }
  isSpeaking = false;
  cooldownUntil = performance.now() + 300;
  if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted');
}

function cleanSpeechText(raw) {
  return String(raw || '')
    .replace(/\$\$[\s\S]+?\$\$|\$[^\n$]+?\$/g, ' formula ')
    .replace(/\|/g, ' , ').replace(/[-]{2,}/g, ' ').replace(/[*#_`~>]/g, ' ').replace(/\s+/g, ' ').trim();
}

function isSelfEcho(transcript) {
  if (!lastSpokenText || !transcript) return false;
  const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const heard = norm(transcript), spoken = norm(lastSpokenText);
  if (heard.length < 4) return false;
  if (spoken.includes(heard)) return true;
  const words = heard.split(' '), set = new Set(spoken.split(' '));
  return words.length >= 3 && words.filter((w) => set.has(w)).length / words.length >= 0.7;
}

export function speakText(text, profile = {}, onStateChange = null) {
  const spoken = cleanSpeechText(text);
  if (!spoken || !window.speechSynthesis) return;
  stopSpeaking();
  lastSpokenText = spoken;
  isSpeaking = true;
  if (typeof onStateChange === 'function') onStateChange('speaking');

  const utter = new SpeechSynthesisUtterance(spoken);
  const targetLang = getBcp47(profile.languageCode);
  utter.lang = targetLang;
  utter.rate = profile.ageGroup === '60+' ? 0.96 : 1.04;

  const voices = window.speechSynthesis.getVoices();
  const match =
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.toLowerCase()) && /india|swara|lekha|heera|neural/i.test(v.name)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
  if (match) utter.voice = match;

  const done = () => {
    isSpeaking = false;
    cooldownUntil = performance.now() + 450;
    if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted');
  };
  utter.onend = done;
  utter.onerror = done;
  window.speechSynthesis.speak(utter);
}

function spawnPreBufferRecorder(stream, getProfile, onTranscript) {
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(stream, { mimeType });
  const chunks = [];
  let keep = false;
  let flushTimer = null;

  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  rec.onstop = () => {
    clearTimeout(flushTimer);
    if (keep && !isSpeaking && chunks.length) {
      sendToWhisper(chunks, 'audio/webm', getProfile(), onTranscript);
    }
  };
  rec.start();

  // Recycle idle pre-buffer every 1.4s so opening 300-1400ms of speech is ALWAYS captured
  flushTimer = setTimeout(() => {
    if (!keep && rec.state === 'recording') {
      try { rec.stop(); } catch (_) {}
      if (isListening && !speechActive) {
        standbyRec = spawnPreBufferRecorder(stream, getProfile, onTranscript);
      }
    }
  }, 1400);

  return {
    promote() { keep = true; clearTimeout(flushTimer); },
    finish() { if (rec.state === 'recording') { try { rec.stop(); } catch (_) {} } },
    discard() { keep = false; clearTimeout(flushTimer); if (rec.state === 'recording') { try { rec.stop(); } catch (_) {} } }
  };
}

export async function startAlwaysOnListener({ getProfile, onTranscript, onStateChange }) {
  if (isListening) {
    if (audioCtx?.state === 'suspended') await audioCtx.resume().catch(() => {});
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    isListening = true;
    if (typeof onStateChange === 'function') onStateChange('listening');

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    window.addEventListener('pointerdown', () => audioCtx?.resume().catch(() => {}), { once: true });

    const source = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    standbyRec = spawnPreBufferRecorder(micStream, getProfile, onTranscript);

    const buf = new Uint8Array(analyser.frequencyBinCount);
    const RMS_THRESHOLD = 8;

    const tick = () => {
      if (!isListening || !analyser) return;
      if (isSpeaking || performance.now() < cooldownUntil) {
        if (speechActive) { speechActive = false; currentRec?.discard(); currentRec = null; }
        vadLoopId = requestAnimationFrame(tick);
        return;
      }

      analyser.getByteTimeDomainData(buf);
      let sq = 0;
      for (let i = 0; i < buf.length; i++) { const d = buf[i] - 128; sq += d * d; }
      const rms = Math.sqrt(sq / buf.length);
      const now = performance.now();

      if (rms > RMS_THRESHOLD) {
        if (!speechActive) {
          speechActive = true;
          currentRec = standbyRec || spawnPreBufferRecorder(micStream, getProfile, onTranscript);
          currentRec.promote();
          standbyRec = null;
        }
        silenceStart = 0;
      } else if (speechActive) {
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > 750) {
          speechActive = false;
          silenceStart = 0;
          currentRec?.finish();
          currentRec = null;
          standbyRec = spawnPreBufferRecorder(micStream, getProfile, onTranscript);
        }
      }
      vadLoopId = requestAnimationFrame(tick);
    };
    vadLoopId = requestAnimationFrame(tick);
  } catch (_) {
    isListening = false;
    if (typeof onStateChange === 'function') onStateChange('muted');
  }
}

export function stopAlwaysOnListener(onStateChange) {
  isListening = false;
  speechActive = false;
  if (vadLoopId) { cancelAnimationFrame(vadLoopId); vadLoopId = null; }
  currentRec?.discard(); currentRec = null;
  standbyRec?.discard(); standbyRec = null;
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (typeof onStateChange === 'function') onStateChange('muted');
}

async function sendToWhisper(chunks, mimeType, profile, onTranscript) {
  try {
    const blob = new Blob(chunks, { type: mimeType });
    if (blob.size < 2600) return;
    const base64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onloadend = () => res(String(r.result).split(',')[1] || '');
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'stt', audioBase64: base64, mimeType, language: profile.languageCode || 'hi' })
    });
    const data = await resp.json();
    const text = (data.text || '').trim();
    if (text && !isSelfEcho(text) && typeof onTranscript === 'function') onTranscript(text);
  } catch (_) {}
}
