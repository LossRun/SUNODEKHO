import { runLiveBurst, stopLivePlayback, isLivePlaying, closeLiveSocket } from './gemini-live.js';

let isListening = false;
let isBusyTurn = false;
let audioCtx = null;
let micStream = null;
let processorNode = null;
let ringBuffer = []; // ~1.0s pre-buffer of 16kHz Int16 PCM chunks
let activePcmChunks = [];
let speechActive = false;
let silenceStart = 0;

const LANG_BCP47 = {
  hi: 'hi-IN', en: 'en-IN', bn: 'bn-IN', mr: 'mr-IN', te: 'te-IN',
  ta: 'ta-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', pa: 'pa-IN',
  or: 'or-IN', as: 'as-IN', ur: 'ur-IN', mai: 'hi-IN', bho: 'hi-IN'
};

export const getBcp47 = (code) => LANG_BCP47[code] || 'hi-IN';
export const isAssistantSpeaking = () => isLivePlaying() || window.speechSynthesis?.speaking;

export function stopSpeaking(onStateChange) {
  stopLivePlayback(onStateChange, isListening);
  if (window.speechSynthesis) {
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }
  isBusyTurn = false;
}

export function speakText(text, profile = {}, onStateChange = null) {
  const clean = String(text || '').replace(/[*#_`~>|]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = getBcp47(profile.languageCode);
  if (typeof onStateChange === 'function') onStateChange('speaking');
  u.onend = () => { if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted'); };
  u.onerror = u.onend;
  window.speechSynthesis.speak(u);
}

function downsampleTo16kInt16(float32, inputRate) {
  const ratio = inputRate / 16000;
  const outLen = Math.floor(float32.length / ratio);
  const int16 = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const s = Math.max(-1, Math.min(1, float32[Math.floor(i * ratio)]));
    int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return int16;
}

function int16ToBase64(int16Arr) {
  const bytes = new Uint8Array(int16Arr.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export async function startAlwaysOnListener({
  getProfile,
  getMemoryStore,
  getRecentHistory,
  onLiveTurnStart,
  onLiveUserTranscript,
  onLiveAssistantText,
  onLiveToolCall,
  onFallbackAudio,
  onStateChange
}) {
  if (isListening) {
    if (audioCtx?.state === 'suspended') await audioCtx.resume().catch(() => {});
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) return;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
    });
    isListening = true;
    if (typeof onStateChange === 'function') onStateChange('listening');

    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    window.addEventListener('pointerdown', () => audioCtx?.resume().catch(() => {}), { once: true });

    const source = audioCtx.createMediaStreamSource(micStream);
    processorNode = audioCtx.createScriptProcessor(4096, 1, 1);
    const sampleRate = audioCtx.sampleRate;
    const RMS_THRESHOLD = 0.022; // Local noise gate (zero API calls below this)

    processorNode.onaudioprocess = (e) => {
      if (!isListening || isBusyTurn || isLivePlaying()) return;

      const input = e.inputBuffer.getChannelData(0);
      let sq = 0;
      for (let i = 0; i < input.length; i++) sq += input[i] * input[i];
      const rms = Math.sqrt(sq / input.length);

      const pcm16 = downsampleTo16kInt16(input, sampleRate);
      const b64 = int16ToBase64(pcm16);
      const now = performance.now();

      if (rms > RMS_THRESHOLD) {
        if (!speechActive) {
          speechActive = true;
          activePcmChunks = [...ringBuffer]; // Include ~1s pre-speech audio so first syllable is never cut
          ringBuffer = [];
        }
        activePcmChunks.push(b64);
        silenceStart = 0;
      } else if (speechActive) {
        activePcmChunks.push(b64);
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > 750) {
          speechActive = false;
          silenceStart = 0;
          const burstChunks = [...activePcmChunks];
          activePcmChunks = [];
          if (burstChunks.length >= 4) {
            dispatchLiveSpeechBurst(burstChunks, {
              getProfile,
              getMemoryStore,
              getRecentHistory,
              onLiveTurnStart,
              onLiveUserTranscript,
              onLiveAssistantText,
              onLiveToolCall,
              onFallbackAudio,
              onStateChange
            });
          }
        }
      } else {
        ringBuffer.push(b64);
        if (ringBuffer.length > 5) ringBuffer.shift(); // Keep ~1.0s rolling pre-buffer locally
      }
    };

    source.connect(processorNode);
    processorNode.connect(audioCtx.destination);
  } catch (_) {
    isListening = false;
    if (typeof onStateChange === 'function') onStateChange('muted');
  }
}

async function dispatchLiveSpeechBurst(pcmChunks, hooks) {
  isBusyTurn = true;
  if (typeof hooks.onLiveTurnStart === 'function') hooks.onLiveTurnStart();
  try {
    await runLiveBurst({
      pcmBase64Chunks: pcmChunks,
      profile: hooks.getProfile(),
      savedMemory: hooks.getMemoryStore(),
      recentHistory: hooks.getRecentHistory(),
      onUserTranscript: hooks.onLiveUserTranscript,
      onAssistantText: hooks.onLiveAssistantText,
      onToolCall: hooks.onLiveToolCall,
      onStateChange: hooks.onStateChange
    });
  } catch (_) {
    if (typeof hooks.onFallbackAudio === 'function') {
      await hooks.onFallbackAudio(pcmChunks);
    }
  } finally {
    isBusyTurn = false;
    if (typeof hooks.onStateChange === 'function' && !isLivePlaying()) {
      hooks.onStateChange(isListening ? 'listening' : 'muted');
    }
  }
}

export function stopAlwaysOnListener(onStateChange) {
  isListening = false;
  speechActive = false;
  closeLiveSocket();
  if (processorNode) { try { processorNode.disconnect(); } catch (_) {} processorNode = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (typeof onStateChange === 'function') onStateChange('muted');
}
