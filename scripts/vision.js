let activeStream = null;
let autoOffTimer = null;
let aimInterval = null;
let torchEnabled = false;
let pendingResolve = null;

const $ = (id) => document.getElementById(id);

export function isCameraOpen() {
  return Boolean(activeStream);
}

export function stopCamera(reason = 'closed') {
  clearTimeout(autoOffTimer);
  clearInterval(aimInterval);
  autoOffTimer = null;
  aimInterval = null;
  torchEnabled = false;

  if (activeStream) {
    activeStream.getTracks().forEach((t) => {
      try { t.stop(); } catch (_) {}
    });
    activeStream = null;
  }

  const video = $('camera-video');
  const drawer = $('camera-drawer');
  const badge = $('cam-privacy-badge');
  if (video) video.srcObject = null;
  if (drawer) {
    drawer.classList.add('hidden');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (badge) {
    badge.textContent = 'Camera OFF';
    badge.classList.remove('cam-active');
  }

  if (pendingResolve) {
    const r = pendingResolve;
    pendingResolve = null;
    r({ success: false, status: reason, message: 'Camera closed before capture.' });
  }
}

export async function toggleTorch() {
  const aim = $('camera-aim-status');
  if (!activeStream) {
    if (aim) aim.textContent = 'पहले कैमरा खोलें';
    return false;
  }
  const track = activeStream.getVideoTracks()[0];
  if (!track) return false;

  const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
  if (!caps.torch) {
    if (aim) aim.textContent = 'इस फ़ोन में कैमरा टॉर्च उपलब्ध नहीं है';
    return false;
  }

  torchEnabled = !torchEnabled;
  try {
    await track.applyConstraints({ advanced: [{ torch: torchEnabled }] });
    if (aim) aim.textContent = torchEnabled ? 'टॉर्च चालू है (Torch ON)' : 'टॉर्च बंद है (Torch OFF)';
    return torchEnabled;
  } catch (_) {
    torchEnabled = false;
    if (aim) aim.textContent = 'टॉर्च ऑन नहीं हो सकी';
    return false;
  }
}

export async function runCameraScan(mode = 'ocr_document', autoOffSeconds = 10, onSpeakHint = null, onCapturedCallback = null) {
  if (activeStream) stopCamera('restarted');

  const drawer = $('camera-drawer');
  const video = $('camera-video');
  const aimStatus = $('camera-aim-status');
  const badge = $('cam-privacy-badge');

  if (!navigator.mediaDevices?.getUserMedia) {
    return { success: false, error: 'Camera API not supported on this browser.' };
  }

  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 }
      },
      audio: false
    });
  } catch (err) {
    // Fallback constraint if exact environment ideal fails on device
    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } catch (err2) {
      return { success: false, error: `Camera error: ${err2.message || err.message}` };
    }
  }

  video.srcObject = activeStream;
  drawer.classList.remove('hidden');
  drawer.setAttribute('aria-hidden', 'false');
  if (badge) {
    badge.textContent = 'Camera ON';
    badge.classList.add('cam-active');
  }
  if (aimStatus) aimStatus.textContent = 'कैमरा तैयार है — "अभी पढ़ें" दबाएं या स्थिर रखें';

  await new Promise((resolve) => {
    const done = () => resolve();
    video.onloadedmetadata = () => {
      video.play().catch(() => {}).finally(done);
    };
    setTimeout(done, 1200);
  });

  return new Promise((resolve) => {
    pendingResolve = resolve;
    let goodFrames = 0;
    let hintedDark = false;

    aimInterval = setInterval(async () => {
      if (!activeStream || video.readyState < 2) return;
      const q = evaluateFrameQuality(video);
      if (q.brightness < 48) {
        if (aimStatus) aimStatus.textContent = 'थोड़ा रोशनी में लाएं या टॉर्च दबाएं';
        if (!hintedDark && typeof onSpeakHint === 'function') {
          hintedDark = true;
          onSpeakHint('थोड़ा रोशनी में लाएं या टॉर्च दबाएं');
        }
        goodFrames = 0;
        return;
      }
      if (q.sharpness < 11) {
        if (aimStatus) aimStatus.textContent = 'फ़ोन स्थिर रखें...';
        goodFrames = 0;
        return;
      }
      goodFrames += 1;
      if (aimStatus) aimStatus.textContent = 'फ़ोटो साफ़ है — पढ़ रहा हूँ...';
      if (goodFrames >= 3) {
        clearInterval(aimInterval);
        clearTimeout(autoOffTimer);
        const res = await captureAndAnalyze(mode);
        pendingResolve = null;
        stopCamera('captured');
        if (typeof onCapturedCallback === 'function') onCapturedCallback(res);
        resolve(res);
      }
    }, 750);

    autoOffTimer = setTimeout(async () => {
      if (!activeStream) return;
      clearInterval(aimInterval);
      const res = await captureAndAnalyze(mode);
      pendingResolve = null;
      stopCamera('timeout_captured');
      if (typeof onCapturedCallback === 'function') onCapturedCallback(res);
      resolve(res);
    }, Math.max(6, autoOffSeconds) * 1000);
  });
}

export async function captureImmediately(mode = 'ocr_document', onCapturedCallback = null) {
  if (!activeStream) return null;
  clearInterval(aimInterval);
  clearTimeout(autoOffTimer);
  const res = await captureAndAnalyze(mode);
  const r = pendingResolve;
  pendingResolve = null;
  stopCamera('manual_captured');
  if (typeof onCapturedCallback === 'function') onCapturedCallback(res);
  if (r) r(res);
  return res;
}

function evaluateFrameQuality(video) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 72;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, 96, 72);
  const { data } = ctx.getImageData(0, 0, 96, 72);
  let sumLum = 0, edgeSum = 0, prev = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sumLum += lum;
    if (i > 0) edgeSum += Math.abs(lum - prev);
    prev = lum;
  }
  const px = data.length / 4;
  return { brightness: sumLum / px, sharpness: edgeSum / px };
}

async function captureAndAnalyze(mode) {
  const video = $('camera-video');
  const canvas = $('camera-canvas');
  const aimStatus = $('camera-aim-status');
  if (!video || !canvas) return { success: false, error: 'Canvas missing' };

  const w = video.videoWidth || 1280;
  const h = video.videoHeight || 720;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, w, h);

  if (aimStatus) aimStatus.textContent = 'विश्लेषण हो रहा है...';

  // Use strong cloud vision first for reliable text, medicine strips, bills & objects
  try {
    const base64Jpeg = canvas.toDataURL('image/jpeg', 0.82).split(',')[1];
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'vision',
        imageBase64: base64Jpeg,
        prompt:
          mode === 'expiry_label'
            ? 'Read the medicine name, composition, dosage, batch, manufacturing date, and expiry date accurately.'
            : 'Read all visible text clearly and identify what object, document, or scene is shown.'
      })
    });
    const data = await resp.json();
    if (resp.ok && data.description) {
      return { success: true, provider: data.provider, analysis: data.description };
    }
  } catch (_) {}

  // Fallback to local Tesseract OCR if offline or cloud vision unavailable
  if (window.Tesseract) {
    try {
      const r = await window.Tesseract.recognize(canvas.toDataURL('image/jpeg', 0.9), 'eng+hin');
      const txt = (r?.data?.text || '').replace(/\s+/g, ' ').trim();
      if (txt) return { success: true, provider: 'local-tesseract', analysis: txt.slice(0, 1500) };
    } catch (_) {}
  }

  return { success: false, error: 'Could not read image clearly.' };
}
