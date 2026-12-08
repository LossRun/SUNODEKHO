let isListening = false;
let isSpeaking = false;
let cooldownUntil = 0;
let lastSpokenText = '';
let audioCtx = null;
let analyser = null;
let micStream = null;
let vadLoopId = null;
let activeRecorder = null;
let recordedChunks = [];
let speechActive = false;
let silenceStart = 0;

const LANG_BCP47 = {
  hi: 'hi-IN', en: 'en-IN', bn: 'bn-IN', mr: 'mr-IN', te: 'te-IN',
  ta: 'ta-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', pa: 'pa-IN',
  or: 'or-IN', as: 'as-IN', ur: 'ur-IN', mai: 'hi-IN', bho: 'hi-IN'
};

export function getBcp47(code) {
  return LANG_BCP47[code] || 'hi-IN';
}

export function isAssistantSpeaking() {
  return isSpeaking;
}

export function stopSpeaking(onStateChange) {
  if (window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }
  isSpeaking = false;
  cooldownUntil = performance.now() + 350;
  if (typeof onStateChange === 'function') {
    onStateChange(isListening ? 'listening' : 'muted');
  }
}

function cleanSpeechText(raw) {
  return String(raw || '')
    .replace(/\$\$[\s\S]+?\$\$|\$[^\n$]+?\$/g, ' formula ')
    .replace(/\|/g, ' , ')
    .replace(/[-]{2,}/g, ' ')
    .replace(/[*#_`~>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSelfEcho(transcript) {
  if (!lastSpokenText || !transcript) return false;
  const norm = (s) =>
    s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  const heard = norm(transcript);
  const spoken = norm(lastSpokenText);
  if (heard.length < 4) return false;
  if (spoken.includes(heard)) return true;
  const words = heard.split(' ');
  const set = new Set(spoken.split(' '));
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
  utter.rate = profile.ageGroup === '60+' ? 0.94 : 1.02;

  const voices = window.speechSynthesis.getVoices();
  const match =
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.toLowerCase()) && /india|swara|lekha|heera|neural/i.test(v.name)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
  if (match) utter.voice = match;

  const done = () => {
    isSpeaking = false;
    cooldownUntil = performance.now() + 550;
    if (typeof onStateChange === 'function') {
      onStateChange(isListening ? 'listening' : 'muted');
    }
  };
  utter.onend = done;
  utter.onerror = done;
  window.speechSynthesis.speak(utter);
}

function startSegmentRecording(stream, getProfile, onTranscript) {
  if (activeRecorder && activeRecorder.state !== 'inactive') return;
  recordedChunks = [];
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/webm')
    ? 'audio/webm'
    : '';

  const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  activeRecorder = rec;

  rec.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recordedChunks.push(e.data);
  };

  rec.onstop = () => {
    const chunks = [...recordedChunks];
    recordedChunks = [];
    activeRecorder = null;
    if (!isSpeaking && chunks.length) {
      sendToWhisper(chunks, rec.mimeType || 'audio/webm', getProfile(), onTranscript);
    }
  };

  rec.start();
}

function stopSegmentRecording() {
  if (activeRecorder && activeRecorder.state === 'recording') {
    try { activeRecorder.stop(); } catch (_) {}
  }
}

export async function startAlwaysOnListener({ getProfile, onTranscript, onStateChange }) {
  if (isListening) {
    if (audioCtx && audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    if (typeof onStateChange === 'function') onStateChange('muted');
    return;
  }

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    isListening = true;
    if (typeof onStateChange === 'function') onStateChange('listening');

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume().catch(() => {});
    }

    const unlockAudio = () => {
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });

    const source = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const buf = new Uint8Array(analyser.frequencyBinCount);
    const RMS_THRESHOLD = 9;

    const tick = () => {
      if (!isListening || !analyser) return;

      if (audioCtx.state === 'suspended') {
        vadLoopId = requestAnimationFrame(tick);
        return;
      }

      if (isSpeaking || performance.now() < cooldownUntil) {
        if (speechActive) {
          speechActive = false;
          recordedChunks = [];
          stopSegmentRecording();
        }
        vadLoopId = requestAnimationFrame(tick);
        return;
      }

      analyser.getByteTimeDomainData(buf);
      let sq = 0;
      for (let i = 0; i < buf.length; i++) {
        const d = buf[i] - 128;
        sq += d * d;
      }
      const rms = Math.sqrt(sq / buf.length);
      const now = performance.now();

      if (rms > RMS_THRESHOLD) {
        if (!speechActive) {
          speechActive = true;
          startSegmentRecording(micStream, getProfile, onTranscript);
        }
        silenceStart = 0;
      } else if (speechActive) {
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > 850) {
          speechActive = false;
          silenceStart = 0;
          stopSegmentRecording();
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
  stopSegmentRecording();
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (typeof onStateChange === 'function') onStateChange('muted');
}

async function sendToWhisper(chunks, mimeType, profile, onTranscript) {
  if (!chunks.length || isSpeaking) return;
  try {
    const cleanType = mimeType.split(';')[0] || 'audio/webm';
    const blob = new Blob(chunks, { type: cleanType });
    if (blob.size < 2500) return;

    const base64 = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onloadend = () => res(String(r.result).split(',')[1] || '');
      r.onerror = rej;
      r.readAsDataURL(blob);
    });

    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'stt',
        audioBase64: base64,
        mimeType: cleanType,
        language: profile.languageCode || 'hi'
      })
    });
    const data = await resp.json();
    const text = (data.text || '').trim();
    if (text && !isSelfEcho(text) && typeof onTranscript === 'function') {
      onTranscript(text);
    }
  } catch (_) {}
}
