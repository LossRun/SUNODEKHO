import { getProfile, saveProfile, getMemoryStore, clearAllLocalData, executeClientTool } from './tools.js';
import { runCameraScan, stopCamera, toggleTorch, captureImmediately, isCameraOpen } from './vision.js';
import { startAlwaysOnListener, stopAlwaysOnListener, speakText, stopSpeaking, isAssistantSpeaking, getBcp47 } from './audio-vad.js';

const LANGUAGES = [
  { code: 'hi', native: 'हिन्दी', latin: 'Hindi' }, { code: 'en', native: 'English', latin: 'English' },
  { code: 'bn', native: 'বাংলা', latin: 'Bengali' }, { code: 'mr', native: 'मराठी', latin: 'Marathi' },
  { code: 'te', native: 'తెలుగు', latin: 'Telugu' }, { code: 'ta', native: 'தமிழ்', latin: 'Tamil' },
  { code: 'gu', native: 'ગુજરાતી', latin: 'Gujarati' }, { code: 'kn', native: 'ಕನ್ನಡ', latin: 'Kannada' },
  { code: 'ml', native: 'മലയാളം', latin: 'Malayalam' }, { code: 'pa', native: 'ਪੰਜਾਬੀ', latin: 'Punjabi' },
  { code: 'or', native: 'ଓଡ଼ିଆ', latin: 'Odia' }, { code: 'as', native: 'অসমীয়া', latin: 'Assamese' },
  { code: 'ur', native: 'اردو', latin: 'Urdu' }, { code: 'mai', native: 'मैथिली', latin: 'Maithili' },
  { code: 'bho', native: 'भोजपुरी', latin: 'Bhojpuri' }
];

const UI_STRINGS = {
  hi: {
    step2_kicker: 'चरण 2 / 5', step2_title: 'आप मुझे किस नाम से बुलाना चाहेंगे?',
    step2_desc: 'कोई भी अपनापन भरा नाम रखें—या Skip दबाकर DekhoSuno रहने दें।',
    step3_kicker: 'चरण 3 / 5', step3_title: 'अपने बारे में थोड़ा बताएं',
    step3_desc: 'इससे मैं आपकी गति और सम्मान के साथ बात कर पाऊँगा।',
    label_your_name: 'आपका नाम', label_age_group: 'उम्र वर्ग', label_city: 'शहर या इलाका (वैकल्पिक)',
    step4_kicker: 'चरण 4 / 5', step4_title: 'मैं आपसे कैसे बात करूँ?', step4_desc: 'अपनी पसंद का तरीका चुनें।',
    style_warm_t: 'अपनापन और सम्मान (Warm)', style_warm_d: 'धैर्य के साथ, "आप / जी" लगाकर सरल शब्दों में।',
    style_concise_t: 'सीधा और संक्षिप्त (Direct)', style_concise_d: 'छोटे और सटीक जवाब।',
    style_detail_t: 'विस्तार से (Detailed)', style_detail_d: 'दवाइयों और कागज़ों की पूरी जानकारी।',
    step5_kicker: 'चरण 5 / 5', step5_title: 'आपको किस काम में मदद चाहिए?',
    step5_desc: 'एक या अधिक चुनें—आप बाद में भी कुछ भी पूछ सकते हैं।',
    qa_med: 'दवाई / कागज़ पढ़ें', qa_keys: 'कहाँ रखा है?', qa_scam: 'मैसेज / स्कैम जाँचें', qa_weather: 'आज का मौसम व हवा',
    btn_camera: 'कैमरा', btn_type: 'लिखें', drawer_title: 'सेटिंग्स और याददाश्त'
  },
  en: {
    step2_kicker: 'Step 2 of 5', step2_title: 'What would you like to call me?',
    step2_desc: 'Give me any name you prefer—or tap Skip to keep DekhoSuno.',
    step3_kicker: 'Step 3 of 5', step3_title: 'Tell me a little about yourself',
    step3_desc: 'This helps me address you respectfully and match your pace.',
    label_your_name: 'Your Name', label_age_group: 'Age Group', label_city: 'City or Area (Optional)',
    step4_kicker: 'Step 4 of 5', step4_title: 'How should I talk to you?', step4_desc: 'Choose your preferred conversation style.',
    style_warm_t: 'Warm & Respectful', style_warm_d: 'Patient, polite ("Aap / Ji"), simple everyday words.',
    style_concise_t: 'Crisp & Direct', style_concise_d: 'Short, straight-to-the-point answers.',
    style_detail_t: 'Detailed & Step-by-Step', style_detail_d: 'Thorough explanations for medicines and documents.',
    step5_kicker: 'Step 5 of 5', step5_title: 'What kind of help do you need?',
    step5_desc: 'Pick one or more—you can always ask anything later.',
    qa_med: 'Read Medicine / Paper', qa_keys: 'Where Did I Keep It?', qa_scam: 'Check Scam SMS', qa_weather: 'Today’s Weather & AQI',
    btn_camera: 'Camera', btn_type: 'Type', drawer_title: 'Settings & Memory'
  }
};

let currentStep = 1, draftProfile = getProfile(), conversationHistory = [], micEnabled = true, isProcessingTurn = false;
const $ = (id) => document.getElementById(id);

document.addEventListener('DOMContentLoaded', () => {
  initTheme(); renderLanguageGrid(); bindOnboardingEvents(); bindWorkspaceEvents();
  const saved = getProfile();
  saved.onboarded ? enterWorkspace() : (showView('onboarding'), applyTranslations(saved.languageCode));
});

function initTheme() { document.documentElement.setAttribute('data-theme', localStorage.getItem('dekhosuno_theme') || 'light'); }
function toggleTheme() {
  const next = (document.documentElement.getAttribute('data-theme') || 'light') === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('dekhosuno_theme', next);
}
function showView(v) {
  $('onboarding-view').classList.toggle('hidden', v === 'home');
  $('home-view').classList.toggle('hidden', v !== 'home');
}

function renderLanguageGrid() {
  const grid = $('language-grid');
  grid.innerHTML = LANGUAGES.map((l) => `<button type="button" class="lang-pill ${draftProfile.languageCode === l.code ? 'selected' : ''}" data-code="${l.code}" data-name="${l.latin}"><span class="native">${l.native}</span><span class="latin">${l.latin}</span></button>`).join('');
  grid.querySelectorAll('.lang-pill').forEach((btn) => btn.addEventListener('click', () => {
    grid.querySelectorAll('.lang-pill').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    draftProfile.languageCode = btn.dataset.code;
    draftProfile.languageName = btn.dataset.name;
    applyTranslations(draftProfile.languageCode);
  }));
}

function applyTranslations(code) {
  const dict = code === 'en' ? UI_STRINGS.en : UI_STRINGS.hi;
  document.querySelectorAll('[data-i18n]').forEach((el) => { if (dict[el.dataset.i18n]) el.textContent = dict[el.dataset.i18n]; });
  updateStepUI();
}

function updateStepUI() {
  document.querySelectorAll('.onboard-step').forEach((s) => s.classList.toggle('active', Number(s.dataset.step) === currentStep));
  $('onboard-progress').style.width = `${currentStep * 20}%`;
  $('onboard-back-btn').classList.toggle('hidden', currentStep === 1);
  const name = $('ai-name-input').value.trim() || draftProfile.aiName || 'DekhoSuno';
  $('onboard-next-btn').textContent = currentStep === 5 ? (draftProfile.languageCode === 'en' ? `Start Using ${name} →` : `${name} शुरू करें →`) : (draftProfile.languageCode === 'en' ? 'Continue →' : 'आगे बढ़ें →');
}

function finishOnboarding() {
  saveProfile({
    ...draftProfile,
    aiName: $('ai-name-input').value.trim() || draftProfile.aiName || 'DekhoSuno',
    userName: $('user-name-input').value.trim(),
    city: $('user-city-input').value.trim(),
    onboarded: true
  });
  enterWorkspace();
}

function bindOnboardingEvents() {
  $('onboard-theme-btn').addEventListener('click', toggleTheme);
  $('onboard-skip-btn').addEventListener('click', finishOnboarding);
  $('onboard-next-btn').addEventListener('click', () => currentStep < 5 ? (currentStep++, updateStepUI()) : finishOnboarding());
  $('onboard-back-btn').addEventListener('click', () => { if (currentStep > 1) { currentStep--; updateStepUI(); } });
  const pick = (sel, cb) => document.querySelectorAll(sel).forEach((el) => el.addEventListener('click', () => { document.querySelectorAll(sel).forEach((x) => x.classList.remove('selected')); el.classList.add('selected'); cb(el); }));
  pick('#ai-name-suggestions .choice-pill', (el) => { $('ai-name-input').value = el.dataset.value; draftProfile.aiName = el.dataset.value; });
  pick('#age-group-chips .choice-pill', (el) => { draftProfile.ageGroup = el.dataset.value; });
  pick('#style-cards .select-card', (el) => { draftProfile.style = el.dataset.value; });
  document.querySelectorAll('#help-needs-chips .choice-pill').forEach((b) => b.addEventListener('click', () => { b.classList.toggle('selected'); draftProfile.helpNeeds = [...document.querySelectorAll('#help-needs-chips .choice-pill.selected')].map((x) => x.dataset.value); }));
  document.querySelectorAll('.voice-fill-btn').forEach((b) => b.addEventListener('click', () => { const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR || !$(b.dataset.target)) return; const r = new SR(); r.lang = getBcp47(draftProfile.languageCode); r.onresult = (e) => { const v = e.results?.[0]?.[0]?.transcript?.trim(); if (v) $(b.dataset.target).value = v; }; r.start(); }));
}

function enterWorkspace() {
  const p = getProfile();
  document.body.classList.toggle('senior-mode', p.ageGroup === '60+');
  applyTranslations(p.languageCode); refreshIdentityUI(p); refreshSavedMemoryDrawer(); showView('home');
  if (micEnabled) startAlwaysOnListener({ getProfile, onTranscript: handleUserQuery, onStateChange: updateVoiceUIState });
}

function refreshIdentityUI(p = getProfile()) {
  $('header-ai-name').textContent = p.aiName || 'DekhoSuno';
  $('drawer-ai-name').value = p.aiName || 'DekhoSuno';
  const who = p.userName ? ` ${p.userName}` : '';
  $('welcome-greeting').textContent = p.languageCode === 'en' ? `Namaste${who}, I am ${p.aiName}.` : `नमस्ते${who}, मैं ${p.aiName} हूँ।`;
  $('welcome-subtitle').textContent = p.languageCode === 'en' ? 'Speak or pick an action below.' : 'बोलें या नीचे से कोई विकल्प चुनें।';
}

function updateVoiceUIState(state) {
  const p = getProfile(), en = p.languageCode === 'en';
  $('voice-orb')?.classList.toggle('listening', state === 'listening');
  $('voice-orb')?.classList.toggle('speaking', state === 'speaking');
  $('mic-status-dot').classList.toggle('live', state === 'listening');
  $('mic-status-dot').classList.toggle('busy', state === 'speaking');
  $('dock-mic-btn').classList.toggle('muted', state === 'muted');
  $('dock-mic-btn').classList.toggle('speaking', state === 'speaking');
  $('mic-state-label').textContent = state === 'speaking' ? (en ? 'Speaking' : 'बोल रहा हूँ') : state === 'muted' ? (en ? 'Muted' : 'बंद है') : (en ? 'Listening' : 'सुन रहा हूँ');
  $('type-stop-icon').textContent = state === 'speaking' ? '⏹️' : '⌨️';
  $('type-stop-label').textContent = state === 'speaking' ? (en ? 'Stop' : 'रुकें') : (en ? 'Type' : 'लिखें');
}

async function triggerDirectCameraScan(mode = 'ocr_document') {
  const p = getProfile();
  $('welcome-hero').classList.add('hidden');
  setToolActivity(true, p.languageCode === 'en' ? 'Opening camera...' : 'कैमरा खुल रहा है...');
  const scan = await runCameraScan(mode, 10, (hint) => speakText(hint, p, updateVoiceUIState));
  if (!scan?.success) {
    setToolActivity(false);
    const msg = scan?.error || (p.languageCode === 'en' ? 'Camera could not start.' : 'कैमरा चालू नहीं हो सका।');
    appendMessage('assistant', p.aiName, msg, true);
    speakText(msg, p, updateVoiceUIState);
    return;
  }
  await handleUserQuery(`Camera scan result (${scan.provider || 'vision'}): ${scan.analysis}`, true);
}

function bindWorkspaceEvents() {
  $('home-theme-btn').addEventListener('click', toggleTheme);

  document.querySelectorAll('.quick-card').forEach((c) => c.addEventListener('click', () => {
    const a = c.dataset.action, p = getProfile();
    if (a === 'scan_medicine') triggerDirectCameraScan('expiry_label');
    else if (a === 'kahaan_rakha') handleUserQuery('मैंने क्या-क्या कहाँ रखा है या सेव किया है, बताएं।');
    else if (a === 'scam_check') { $('text-input-bar').classList.remove('hidden'); $('chat-text-input').placeholder = 'संदिग्ध SMS या लिंक यहाँ पेस्ट करें...'; $('chat-text-input').focus(); }
    else if (a === 'weather_aqi') handleUserQuery(`आज ${p.city || 'Noida'} में मौसम और AQI कैसा है?`);
  }));

  $('dock-camera-btn').addEventListener('click', () => {
    if (isCameraOpen()) stopCamera('user_closed');
    else triggerDirectCameraScan('ocr_document');
  });

  $('close-camera-btn').addEventListener('click', () => stopCamera('user_closed'));
  $('torch-toggle-btn').addEventListener('click', () => toggleTorch());
  $('capture-now-btn').addEventListener('click', async () => {
    const p = getProfile();
    setToolActivity(true, p.languageCode === 'en' ? 'Reading photo...' : 'फ़ोटो पढ़ रहा हूँ...');
    const scan = await captureImmediately('ocr_document');
    if (scan?.success) await handleUserQuery(`Camera scan result (${scan.provider || 'vision'}): ${scan.analysis}`, true);
    else setToolActivity(false);
  });

  $('dock-mic-btn').addEventListener('click', () => {
    micEnabled = !micEnabled;
    if (micEnabled) startAlwaysOnListener({ getProfile, onTranscript: handleUserQuery, onStateChange: updateVoiceUIState });
    else { stopSpeaking(); stopAlwaysOnListener(updateVoiceUIState); }
  });

  $('dock-type-stop-btn').addEventListener('click', () => {
    if (isAssistantSpeaking()) return stopSpeaking(updateVoiceUIState);
    $('text-input-bar').classList.toggle('hidden');
    if (!$('text-input-bar').classList.contains('hidden')) $('chat-text-input').focus();
  });

  const sendText = () => {
    const v = $('chat-text-input').value.trim();
    if (!v) return;
    $('chat-text-input').value = '';
    $('text-input-bar').classList.add('hidden');
    handleUserQuery(v);
  };
  $('send-text-btn').addEventListener('click', sendText);
  $('chat-text-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });

  const drawer = $('settings-drawer'), openD = () => { refreshSavedMemoryDrawer(); drawer.classList.remove('hidden'); }, closeD = () => drawer.classList.add('hidden');
  $('menu-drawer-btn').addEventListener('click', openD);
  $('ai-identity-pill').addEventListener('click', openD);
  $('close-drawer-btn').addEventListener('click', closeD);
  drawer.addEventListener('click', (e) => { if (e.target === drawer) closeD(); });

  $('save-ai-name-btn').addEventListener('click', () => {
    const v = $('drawer-ai-name').value.trim();
    if (!v) return;
    refreshIdentityUI(saveProfile({ aiName: v }));
    closeD();
  });

  $('reopen-onboard-btn').addEventListener('click', () => {
    closeD(); currentStep = 1; draftProfile = getProfile(); renderLanguageGrid(); updateStepUI(); showView('onboarding');
  });

  $('clear-all-data-btn').addEventListener('click', () => {
    clearAllLocalData(); conversationHistory = []; $('message-list').innerHTML = ''; $('welcome-hero').classList.remove('hidden');
    refreshSavedMemoryDrawer(); closeD();
    speakText('सारा डेटा मिटा दिया गया है।', getProfile(), updateVoiceUIState);
  });
}

function refreshSavedMemoryDrawer() {
  const entries = Object.entries(getMemoryStore().kahaan_rakha || {});
  $('saved-count-badge').textContent = String(entries.length);
  $('saved-items-list').innerHTML = entries.length
    ? entries.map(([k, v]) => `<li><strong>${esc(v.item || k)}</strong>: ${esc(v.location)}<br/><small style="color:var(--text-secondary)">${esc(v.saved_at || '')}</small></li>`).join('')
    : '<li>अभी तक कोई चीज़ सेव नहीं की गई है।</li>';
}

async function handleUserQuery(userText, isInternalScan = false) {
  const clean = (userText || '').trim();
  if (!clean) return;
  if (/^(रुकें?|रुको|चुप|stop|ruko|quiet)$/i.test(clean)) return stopSpeaking(updateVoiceUIState);
  if (/^(कैमरा बंद|camera band|close camera)$/i.test(clean)) return stopCamera('voice_closed');
  if (/^(टॉर्च चलाओ|टॉर्च ऑन|torch on|flashlight on)$/i.test(clean)) return void (await toggleTorch());

  if (isProcessingTurn) return;
  isProcessingTurn = true;

  const profile = getProfile();
  const savedMemory = getMemoryStore();
  $('welcome-hero').classList.add('hidden');
  appendMessage('user', profile.userName || 'आप', isInternalScan ? '📷 कैमरा से स्कैन किया गया' : clean);
  conversationHistory.push({ role: 'user', content: clean });
  if (conversationHistory.length > 16) conversationHistory = conversationHistory.slice(-16);

  setToolActivity(true, profile.languageCode === 'en' ? 'Thinking...' : 'सोच रहा हूँ...');

  try {
    let steps = 0, finalReply = '';
    while (steps++ < 4) {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'chat', messages: conversationHistory, profile, savedMemory, fastRoute: clean.length < 20 && steps === 1 })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Network error');
      if (data.toolCalls?.length) {
        conversationHistory.push(data.rawAssistantMessage || { role: 'assistant', content: data.reply || '' });
        for (const call of data.toolCalls) {
          setToolActivity(true, call.name);
          const out = await executeClientTool(call.name, call.arguments, {
            onRenameAI: (n) => refreshIdentityUI({ ...getProfile(), aiName: n }),
            onMemoryUpdated: refreshSavedMemoryDrawer,
            onActivateCamera: (m, s) => runCameraScan(m, s, (h) => speakText(h, profile, updateVoiceUIState))
          });
          conversationHistory.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: JSON.stringify(out) });
        }
        continue;
      }
      finalReply = data.reply || '';
      if (finalReply) conversationHistory.push({ role: 'assistant', content: finalReply });
      break;
    }

    setToolActivity(false);
    if (finalReply) {
      appendMessage('assistant', profile.aiName, finalReply, /सावधान|फ़र्ज़ी|फर्जी|scam|expired|समाप्त|warning/i.test(finalReply));
      speakText(finalReply, profile, updateVoiceUIState, { getProfile, onTranscript: handleUserQuery, onStateChange: updateVoiceUIState });
    }
  } catch {
    setToolActivity(false);
    const fb = profile.languageCode === 'en' ? 'Network error. Please try again.' : 'नेटवर्क में दिक्कत आई, दोबारा कोशिश करें।';
    appendMessage('assistant', profile.aiName, fb, true);
    speakText(fb, profile, updateVoiceUIState);
  } finally { isProcessingTurn = false; }
}

function setToolActivity(v, t = '') { $('tool-activity-text').textContent = t; $('tool-activity-bar').classList.toggle('hidden', !v); }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function formatRichMessageHtml(raw) {
  const math = [];
  let txt = String(raw).replace(/\$\$([\s\S]+?)\$\$|\$([^\n$]+?)\$/g, (m) => `@@M${math.push(m) - 1}@@`).replace(/\s+-\s+(\*\*|[-•*])/g, '\n$1');
  const fmt = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/@@M(\d+)@@/g, (_, i) => math[Number(i)]);
  let html = '', ul = false;
  for (const l of txt.split(/\r?\n/)) {
    const line = l.trim();
    if (!line) { if (ul) { html += '</ul>'; ul = false; } continue; }
    const bm = line.match(/^[-•*]\s+(.*)$/);
    if (bm) { if (!ul) { html += '<ul class="msg-list">'; ul = true; } html += `<li>${fmt(bm[1])}</li>`; }
    else { if (ul) { html += '</ul>'; ul = false; } html += `<p>${fmt(line)}</p>`; }
  }
  return (ul ? html + '</ul>' : html) || `<p>${fmt(raw)}</p>`;
}

function appendMessage(role, sender, text, isAlert = false) {
  const card = document.createElement('article');
  card.className = `msg-card ${role}${isAlert ? ' alert' : ''}`;
  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = formatRichMessageHtml(text);
  if (window.renderMathInElement) window.renderMathInElement(body, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: false });
  card.innerHTML = `<span class="msg-meta">${esc(sender)}</span>`;
  card.appendChild(body);
  $('message-list').appendChild(card);
  $('chat-stage').scrollTop = $('chat-stage').scrollHeight;
}
