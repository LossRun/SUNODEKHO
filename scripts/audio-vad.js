let isListening = false;
let isSpeaking = false;
let cooldownUntil = 0;
let lastSpokenText = '';
let recognition = null;
let restartTimer = null;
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

function pauseRecognitionHardware() {
  clearTimeout(restartTimer);
  if (recognition) {
    try {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
    } catch (_) {}
    recognition = null;
  }
}

function resumeRecognitionHardware(getProfile, onTranscript, onStateChange) {
  if (!isListening || isSpeaking) return;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRec) {
    startNativeSpeechLoop(SpeechRec, getProfile, onTranscript, onStateChange);
  }
}

function isSelfEcho(transcript) {
  if (!lastSpokenText || !transcript) return false;
  const norm = (s) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();

  const heard = norm(transcript);
  const spoken = norm(lastSpokenText);
  if (heard.length < 4) return false;
  if (spoken.includes(heard)) return true;

  const heardWords = heard.split(' ');
  const spokenSet = new Set(spoken.split(' '));
  const overlap = heardWords.filter((w) => spokenSet.has(w)).length;
  return heardWords.length >= 3 && overlap / heardWords.length >= 0.7;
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
  cooldownUntil = performance.now() + 300;
  if (typeof onStateChange === 'function') {
    onStateChange(isListening ? 'listening' : 'muted');
  }
}

/**
 * Speaks response aloud while physically aborting mic recognition until
 * speech + 550ms room-echo tail completes.
 */
export function speakText(text, profile = {}, onStateChange = null, listenerHooks = null) {
  if (!text) return;
  stopSpeaking();

  const cleanText = text
    .replace(/[*#_`~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  lastSpokenText = cleanText;

  if (!window.speechSynthesis) return;

  // 1. Physically shut off SpeechRecognition before speaker plays a single syllable
  isSpeaking = true;
  pauseRecognitionHardware();
  if (typeof onStateChange === 'function') onStateChange('speaking');

  const utter = new SpeechSynthesisUtterance(cleanText);
  const targetLang = getBcp47(profile.languageCode);
  utter.lang = targetLang;
  utter.rate = profile.ageGroup === '60+' ? 0.92 : 1.02;
  utter.pitch = 1.0;

  const voices = window.speechSynthesis.getVoices();
  const preferredVoice =
    voices.find(
      (v) =>
        v.lang.toLowerCase().startsWith(targetLang.toLowerCase()) &&
        /swara|lekha|heera|neural|india/i.test(v.name)
    ) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));

  if (preferredVoice) utter.voice = preferredVoice;

  const finishSpeaking = () => {
    isSpeaking = false;
    // 2. 550ms tail guard so speaker reverb fades before mic re-opens
    cooldownUntil = performance.now() + 550;
    if (typeof onStateChange === 'function') {
      onStateChange(isListening ? 'listening' : 'muted');
    }
    if (isListening && listenerHooks) {
      restartTimer = setTimeout(() => {
        resumeRecognitionHardware(
          listenerHooks.getProfile,
          listenerHooks.onTranscript,
          listenerHooks.onStateChange
        );
      }, 550);
    }
  };

  utter.onend = finishSpeaking;
  utter.onerror = finishSpeaking;

  window.speechSynthesis.speak(utter);
}

/**
 * Starts the always-on local VAD listener.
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
  pauseRecognitionHardware();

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
    if (!isListening || isSpeaking) return;

    const waitMs = cooldownUntil - performance.now();
    if (waitMs > 0) {
      restartTimer = setTimeout(launch, waitMs);
      return;
    }

    const profile = getProfile();
    recognition = new SpeechRec();
    recognition.lang = getBcp47(profile.languageCode);
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      if (isSpeaking || performance.now() < cooldownUntil) return;
      const transcript = event.results?.[0]?.[0]?.transcript?.trim();
      if (!transcript || isSelfEcho(transcript)) return;

      if (typeof onTranscript === 'function') {
        onTranscript(transcript, { getProfile, onTranscript, onStateChange });
      }
    };

    recognition.onerror = () => {};

    recognition.onend = () => {
      recognition = null;
      if (isListening && !isSpeaking) {
        restartTimer = setTimeout(launch, 160);
      } else if (!isListening && typeof onStateChange === 'function') {
        onStateChange('muted');
      }
    };

    try {
      recognition.start();
    } catch (_) {
      restartTimer = setTimeout(launch, 400);
    }
  };

  launch();
}

async function startWebAudioVadWhisperLoop(getProfile, onTranscript, onStateChange) {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    mediaRecorder = mimeType ? new MediaRecorder(micStream, { mimeType }) : new MediaRecorder(micStream);

    mediaRecorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0 || isSpeaking || performance.now() < cooldownUntil) return;
      if (speechActive) {
        activeSpeechChunks.push(e.data);
      } else {
        preBufferChunks.push(e.data);
        if (preBufferChunks.length > 2) preBufferChunks.shift();
      }
    };

    mediaRecorder.start(250);

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    const RMS_THRESHOLD = 18;

    const monitorVad = () => {
      if (!isListening || !analyser) return;

      if (isSpeaking || performance.now() < cooldownUntil) {
        speechActive = false;
        activeSpeechChunks = [];
        preBufferChunks = [];
        vadLoopId = requestAnimationFrame(monitorVad);
        return;
      }

      analyser.getByteTimeDomainData(dataArray);

      let sumSq = 0;
      for (let i = 0; i < dataArray.length; i++) {
        const norm = dataArray[i] - 128;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / dataArray.length);
      const now = performance.now();

      if (rms > RMS_THRESHOLD) {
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
  if (!chunks.length || isSpeaking) return;
  try {
    const blob = new Blob(chunks, { type: mimeType || 'audio/webm' });
    if (blob.size < 1800) return;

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
    const text = (data.text || '').trim();
    if (text && !isSelfEcho(text) && typeof onTranscript === 'function') {
      onTranscript(text);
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
