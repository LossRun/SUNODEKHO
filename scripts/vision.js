let activeStream = null;
let autoOffTimer = null;
let aimInterval = null;
let torchEnabled = false;
let pendingResolve = null;

const els = () => ({
  drawer: document.getElementById('camera-drawer'),
  video: document.getElementById('camera-video'),
  canvas: document.getElementById('camera-canvas'),
  aimStatus: document.getElementById('camera-aim-status'),
  privacyBadge: document.getElementById('cam-privacy-badge')
});

export function isCameraOpen() {
  return Boolean(activeStream);
}

/**
 * Turns off camera hardware immediately via track.stop() and hides the drawer.
 */
export function stopCamera(reason = 'closed') {
  clearTimeout(autoOffTimer);
  clearInterval(aimInterval);
  autoOffTimer = null;
  aimInterval = null;
  torchEnabled = false;

  if (activeStream) {
    activeStream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_) {}
    });
    activeStream = null;
  }

  const { drawer, video, privacyBadge } = els();
  if (video) video.srcObject = null;
  if (drawer) {
    drawer.classList.add('hidden');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (privacyBadge) {
    privacyBadge.textContent = 'Camera OFF';
    privacyBadge.classList.remove('cam-active');
  }

  if (pendingResolve) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve({ success: false, status: reason, message: 'Camera closed before capture.' });
  }
}

/**
 * Toggles smartphone rear flash/torch if supported by the camera track.
 */
export async function toggleTorch() {
  if (!activeStream) return false;
  const track = activeStream.getVideoTracks()[0];
  if (!track || !track.getCapabilities) return false;

  const caps = track.getCapabilities();
  if (!caps.torch) return false;

  torchEnabled = !torchEnabled;
  await track.applyConstraints({ advanced: [{ torch: torchEnabled }] });
  return torchEnabled;
}

/**
 * Opens the rear camera, guides framing aloud, captures frame, runs OCR or Vision API,
 * and shuts off the hardware LED immediately.
 */
export async function runCameraScan(mode = 'ocr_document', autoOffSeconds = 8, onSpeakHint = null) {
  if (activeStream) stopCamera('restarted');

  const { drawer, video, aimStatus, privacyBadge } = els();

  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 960 }
      },
      audio: false
    });
  } catch (err) {
    return {
      success: false,
      error: 'Camera permission denied or unavailable.',
      details: err.message
    };
  }

  video.srcObject = activeStream;
  drawer.classList.remove('hidden');
  drawer.setAttribute('aria-hidden', 'false');
  if (privacyBadge) {
    privacyBadge.textContent = 'Camera ON';
    privacyBadge.classList.add('cam-active');
  }

  await new Promise((resolve) => {
    video.onloadedmetadata = () => {
      video.play().catch(() => {});
      resolve();
    };
  });

  return new Promise((resolve) => {
    pendingResolve = resolve;
    let goodFrames = 0;
    let hintedDark = false;
    let hintedBlur = false;

    aimInterval = setInterval(async () => {
      if (!activeStream || video.readyState < 2) return;
      const quality = evaluateFrameQuality(video);

      if (quality.brightness < 55) {
        aimStatus.textContent = 'थोड़ा रोशनी में लाएं (Too dark)';
        if (!hintedDark && typeof onSpeakHint === 'function') {
          hintedDark = true;
          onSpeakHint('थोड़ा रोशनी में लाएं');
        }
        goodFrames = 0;
        return;
      }

      if (quality.sharpness < 14) {
        aimStatus.textContent = 'फ़ोन स्थिर रखें (Hold steady)';
        if (!hintedBlur && typeof onSpeakHint === 'function') {
          hintedBlur = true;
          onSpeakHint('फ़ोन थोड़ा स्थिर रखें');
        }
        goodFrames = 0;
        return;
      }

      aimStatus.textContent = 'फ़ोटो साफ़ है — पढ़ रहा हूँ...';
      goodFrames += 1;

      if (goodFrames >= 2) {
        clearInterval(aimInterval);
        aimInterval = null;
        const result = await captureAndAnalyze(mode);
        pendingResolve = null;
        stopCamera('captured');
        resolve(result);
      }
    }, 650);

    autoOffTimer = setTimeout(async () => {
      if (!activeStream) return;
      clearInterval(aimInterval);
      aimInterval = null;
      const result = await captureAndAnalyze(mode);
      pendingResolve = null;
      stopCamera('timeout_captured');
      resolve(result);
    }, Math.max(4, autoOffSeconds) * 1000);
  });
}

/**
 * Manual instant capture button trigger inside the camera drawer.
 */
export async function captureImmediately(mode = 'ocr_document') {
  if (!activeStream) return null;
  clearInterval(aimInterval);
  clearTimeout(autoOffTimer);
  const result = await captureAndAnalyze(mode);
  const resolve = pendingResolve;
  pendingResolve = null;
  stopCamera('manual_captured');
  if (resolve) resolve(result);
  return result;
}

/**
 * Evaluates luminance and edge variance (sharpness) on a tiny downscaled sample.
 */
function evaluateFrameQuality(video) {
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 96;
  sampleCanvas.height = 72;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, 96, 72);

  const { data } = ctx.getImageData(0, 0, 96, 72);
  let sumLum = 0;
  let edgeDiffSum = 0;
  let prevLum = 0;

  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sumLum += lum;
    if (i > 0) edgeDiffSum += Math.abs(lum - prevLum);
    prevLum = lum;
  }

  const pixels = data.length / 4;
  return {
    brightness: sumLum / pixels,
    sharpness: edgeDiffSum / pixels
  };
}

/**
 * Layer A: Local Tesseract.js WASM OCR first (0 API tokens).
 * Layer B: Falls back to /api/chat (mode: 'vision') for physical objects, currency, or low-text scenes.
 */
async function captureAndAnalyze(mode) {
  const { video, canvas, aimStatus } = els();
  if (!video || !canvas) return { success: false, error: 'Canvas unavailable' };

  canvas.width = video.videoWidth || 1024;
  canvas.height = video.videoHeight || 768;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  // Layer A: Local WASM OCR for documents & medicine strips
  if (mode !== 'object_scene' && window.Tesseract) {
    try {
      if (aimStatus) aimStatus.textContent = 'अक्षर पढ़ रहा हूँ (Local OCR)...';
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      const workerRes = await window.Tesseract.recognize(dataUrl, 'eng+hin');
      const cleanedText = (workerRes?.data?.text || '').replace(/\s+/g, ' ').trim();

      if (cleanedText.length >= 12) {
        return {
          success: true,
          layer: 'Layer A (Local WASM OCR)',
          extracted_text: cleanedText.slice(0, 1500)
        };
      }
    } catch (_) {
      // Fall through to Layer B cloud vision if WASM OCR fails
    }
  }

  // Layer B: Cloud Multimodal Vision (gemini-3.1-flash-lite -> qwen3.8-27b)
  try {
    if (aimStatus) aimStatus.textContent = 'वस्तु की पहचान हो रही है...';
    const base64Jpeg = canvas.toDataURL('image/jpeg', 0.72).split(',')[1];
    const resp = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'vision',
        imageBase64: base64Jpeg,
        prompt:
          mode === 'expiry_label'
            ? 'Read the medicine name, dosage, manufacturing date, and expiry date from this image.'
            : 'Describe clearly what object, Indian currency note, or scene is shown here.'
      })
    });

    const data = await resp.json();
    if (data.description) {
      return {
        success: true,
        layer: `Layer B (${data.provider || 'Cloud Vision'})`,
        scene_description: data.description
      };
    }
  } catch (err) {
    return { success: false, error: 'Vision analysis failed', details: err.message };
  }

  return { success: false, error: 'Could not read text or identify object clearly.' };
}
