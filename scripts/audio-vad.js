let isListening = false;
let isSpeaking = false;
let recognition = null;
let audioCtx = null;
let analyser = null;
let micStream = null;
let mediaRecorder = null;
let vadLoopId = null;
let preBufferChunks = [];
let activeSpeechChunks = [];
let speechActive = false;
let silenceStart = 0;

const LANG_BCP47 = {
  hi: 'hi-IN',
  en: 'en-IN',
  bn: 'bn-IN',
  mr: 'mr-IN',
  te: 'te-IN',
  ta: 'ta-IN',
  gu: 'gu-IN',
  kn: 'kn-IN',
  ml: 'ml-IN',
  pa: 'pa-IN',
  or: 'or-IN',
  as: 'as-IN',
  ur: 'ur-IN',
  mai: 'hi-IN',
  bho: 'hi-IN'
};

export function getBcp47(langCode) {
  return LANG_BCP47[langCode] || 'hi-IN';
}

export function isAssistantSpeaking() {
  return isSpeaking;
}

/**
 * Stops any ongoing TTS speech immediately ("Ruko" / Stop command).
 */
export function stopSpeaking(onStateChange) {
  if (window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch (_) {}
  }
  isSpeaking = false;
  if (typeof onStateChange === 'function') onStateChange('listening');
}

/**
 * Speaks response aloud in the user's chosen Indian language, adjusting speed for 60+ Seniors,
 * while temporarily muting self-echo on the microphone.
 */
export function speakText(text, profile = {}, onStateChange = null) {
  if (!text) return;
  stopSpeaking();

  const cleanText = text
    .replace(/[*#_`~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!window.speechSynthesis) return;

  const utter = new SpeechSynthesisUtterance(cleanText);
  const targetLang = getBcp47(profile.languageCode);
  utter.lang = targetLang;
  utter.rate = profile.ageGroup === '60+' ? 0.92 : 1.02;
  utter.pitch = 1.0;

  const voices = window.speechSynthesis.getVoices();
  const preferredVoice =
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.toLowerCase()) && /swara|lekha|heera|neural|india/i.test(v.name)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));

  if (preferredVoice) utter.voice = preferredVoice;

  utter.onstart = () => {
    isSpeaking = true;
    if (typeof onStateChange === 'function') onStateChange('speaking');
  };

  utter.onend = () => {
    isSpeaking = false;
    if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted');
  };

  utter.onerror = () => {
    isSpeaking = false;
    if (typeof onStateChange === 'function') onStateChange(isListening ? 'listening' : 'muted');
  };

  window.speechSynthesis.speak(utter);
}

/**
 * Starts the always-on local VAD listener.
 * Uses native Web SpeechRecognition for 0-cost real-time Hindi/Indic STT where supported,
 * plus a Web Audio API RMS gate + 500ms pre-buffer backed by Groq Whisper STT.
 */
export async function startAlwaysOnListener({ getProfile, onTranscript, onStateChange }) {
  if (isListening) return;
  isListening = true;
  if (typeof onStateChange === 'function') onStateChange('listening');

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (SpeechRec) {
    startNativeSpeechLoop(SpeechRec, getProfile, onTranscript, onStateChange);
  } else {
    await startWebAudioVadWhisperLoop(getProfile, onTranscript, onStateChange);
  }
}

export function stopAlwaysOnListener(onStateChange) {
  isListening = false;
  if (recognition) {
    try {
      recognition.onend = null;
      recognition.stop();
    } catch (_) {}
    recognition = null;
  }
  if (vadLoopId) {
    cancelAnimationFrame(vadLoopId);
    vadLoopId = null;
  }
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.stop();
    } catch (_) {}
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  if (typeof onStateChange === 'function') onStateChange('muted');
}

function startNativeSpeechLoop(SpeechRec, getProfile, onTranscript, onStateChange) {
  const launch = () => {
    if (!isListening) return;
    const profile = getProfile();
    recognition = new SpeechRec();
    recognition.lang = getBcp47(profile.languageCode);
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      if (isSpeaking) return;
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (transcript && typeof onTranscript === 'function') {
        onTranscript(transcript);
      }
    };

    recognition.onerror = () => {
      // Self-healing restart on no-speech or transient network error
    };

    recognition.onend = () => {
      if (isListening) {
        setTimeout(launch, 120);
      } else if (typeof onStateChange === 'function') {
        onStateChange('muted');
      }
    };

    try {
      recognition.start();
    } catch (_) {
      setTimeout(launch, 400);
    }
  };

  launch();
}

async function startWebAudioVadWhisperLoop(getProfile, onTranscript, onStateChange) {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    mediaRecorder = mimeType ? new MediaRecorder(micStream, { mimeType }) : new MediaRecorder(micStream);

    mediaRecorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      if (speechActive) {
        activeSpeechChunks.push(e.data);
      } else {
        // Keep a rolling ~500ms pre-buffer (2 chunks of 250ms) so opening syllables never clip
        preBufferChunks.push(e.data);
        if (preBufferChunks.length > 2) preBufferChunks.shift();
      }
    };

    mediaRecorder.start(250);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    const RMS_THRESHOLD = 18;

    const monitorVad = () => {
      if (!isListening || !analyser) return;
      analyser.getByteTimeDomainData(dataArray);

      let sumSq = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const norm = dataArray[i] - 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / dataArray.length);
      const now = performance.now();

      if (!isSpeaking && rms > RMS_THRESHOLD) {
        if (!speechActive) {
          speechActive = true;
          activeSpeechChunks = [...preBufferChunks];
          preBufferChunks = [];
          if (typeof onStateChange === 'function') onStateChange('hearing');
        }
        silenceStart = 0;
      } else if (speechActive) {
        if (!silenceStart) silenceStart = now;
        if (now - silenceStart > 900) {
          speechActive = false;
          silenceStart = 0;
          if (typeof onStateChange === 'function') onStateChange('listening');
          const chunksToSend = [...activeSpeechChunks];
          activeSpeechChunks = [];
          sendChunksToWhisper(chunksToSend, mediaRecorder.mimeType, getProfile(), onTranscript);
        }
      }

      vadLoopId = requestAnimationFrame(monitorVad);
    };

    vadLoopId = requestAnimationFrame(monitorVad);
  } catch (err) {
    isListening = false;
    if (typeof onStateChange === 'function') onStateChange('muted');
  }
}

async function sendChunksToWhisper(chunks, mimeType, profile, onTranscript) {
  if (!chunks.length) return;
  try {
    const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
    if (blob.size < 1800) return; // Ignore tiny clicks/noise

    const base64 = await blobToBase64(blob);
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'stt',
        audioBase64: base64,
        mimeType: mimeType || 'audio/webm',
        language: profile.languageCode || 'hi'
      })
    });

    const data = await resp.json();
    if (data.text && data.text.trim() && typeof onTranscript === 'function') {
      onTranscript(data.text.trim());
    }
  } catch (_) {}
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
