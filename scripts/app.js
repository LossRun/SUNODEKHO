import {
  getProfile,
  saveProfile,
  getMemoryStore,
  clearAllLocalData,
  executeClientTool
} from './tools.js';
import {
  runCameraScan,
  stopCamera,
  toggleTorch,
  captureImmediately,
  isCameraOpen
} from './vision.js';
import {
  startAlwaysOnListener,
  stopAlwaysOnListener,
  speakText,
  stopSpeaking,
  isAssistantSpeaking,
  getBcp47
} from './audio-vad.js';

const LANGUAGES = [
  { code: 'hi', native: 'हिन्दी', latin: 'Hindi' },
  { code: 'en', native: 'English', latin: 'English' },
  { code: 'bn', native: 'বাংলা', latin: 'Bengali' },
  { code: 'mr', native: 'मराठी', latin: 'Marathi' },
  { code: 'te', native: 'తెలుగు', latin: 'Telugu' },
  { code: 'ta', native: 'தமிழ்', latin: 'Tamil' },
  { code: 'gu', native: 'ગુજરાતી', latin: 'Gujarati' },
  { code: 'kn', native: 'ಕನ್ನಡ', latin: 'Kannada' },
  { code: 'ml', native: 'മലയാളം', latin: 'Malayalam' },
  { code: 'pa', native: 'ਪੰਜਾਬੀ', latin: 'Punjabi' },
  { code: 'or', native: 'ଓଡ଼ିଆ', latin: 'Odia' },
  { code: 'as', native: 'অসমীয়া', latin: 'Assamese' },
  { code: 'ur', native: 'اردو', latin: 'Urdu' },
  { code: 'mai', native: 'मैथिली', latin: 'Maithili' },
  { code: 'bho', native: 'भोजपुरी', latin: 'Bhojpuri' }
];

const UI_STRINGS = {
  hi: {
    step2_kicker: 'चरण 2 / 5',
    step2_title: 'आप मुझे किस नाम से बुलाना चाहेंगे?',
    step2_desc: 'कोई भी अपनापन भरा नाम रखें—या Skip दबाकर DekhoSuno रहने दें।',
    step3_kicker: 'चरण 3 / 5',
    step3_title: 'अपने बारे में थोड़ा बताएं',
    step3_desc: 'इससे मैं आपकी गति और सम्मान के साथ बात कर पाऊँगा।',
    label_your_name: 'आपका नाम',
    label_age_group: 'उम्र वर्ग',
    label_city: 'शहर या इलाका (वैकल्पिक)',
    step4_kicker: 'चरण 4 / 5',
    step4_title: 'मैं आपसे कैसे बात करूँ?',
    step4_desc: 'अपनी पसंद का तरीका चुनें।',
    style_warm_t: 'अपनापन और सम्मान (Warm)',
    style_warm_d: 'धैर्य के साथ, "आप / जी" लगाकर सरल शब्दों में।',
    style_concise_t: 'सीधा और संक्षिप्त (Direct)',
    style_concise_d: 'छोटे और सटीक जवाब।',
    style_detail_t: 'विस्तार से (Detailed)',
    style_detail_d: 'दवाइयों और कागज़ों की पूरी जानकारी।',
    step5_kicker: 'चरण 5 / 5',
    step5_title: 'आपको किस काम में मदद चाहिए?',
    step5_desc: 'एक या अधिक चुनें—आप बाद में भी कुछ भी पूछ सकते हैं।',
    qa_med: 'दवाई / कागज़ पढ़ें',
    qa_keys: 'कहाँ रखा है?',
    qa_scam: 'मैसेज / स्कैम जाँचें',
    qa_weather: 'आज का मौसम व हवा',
    btn_camera: 'कैमरा',
    btn_type: 'लिखें',
    drawer_title: 'सेटिंग्स और याददाश्त'
  },
  en: {
    step2_kicker: 'Step 2 of 5',
    step2_title: 'What would you like to call me?',
    step2_desc: 'Give me any name you prefer—or tap Skip to keep DekhoSuno.',
    step3_kicker: 'Step 3 of 5',
    step3_title: 'Tell me a little about yourself',
    step3_desc: 'This helps me address you respectfully and match your pace.',
    label_your_name: 'Your Name',
    label_age_group: 'Age Group',
    label_city: 'City or Area (Optional)',
    step4_kicker: 'Step 4 of 5',
    step4_title: 'How should I talk to you?',
    step4_desc: 'Choose your preferred conversation style.',
    style_warm_t: 'Warm & Respectful',
    style_warm_d: 'Patient, polite ("Aap / Ji"), simple everyday words.',
    style_concise_t: 'Crisp & Direct',
    style_concise_d: 'Short, straight-to-the-point answers.',
    style_detail_t: 'Detailed & Step-by-Step',
    style_detail_d: 'Thorough explanations for medicines and documents.',
    step5_kicker: 'Step 5 of 5',
    step5_title: 'What kind of help do you need?',
    step5_desc: 'Pick one or more—you can always ask anything later.',
    qa_med: 'Read Medicine / Paper',
    qa_keys: 'Where Did I Keep It?',
    qa_scam: 'Check Scam SMS',
    qa_weather: 'Today’s Weather & AQI',
    btn_camera: 'Camera',
    btn_type: 'Type',
    drawer_title: 'Settings & Memory'
  }
};

let currentStep = 1;
let draftProfile = getProfile();
let conversationHistory = [];
let micEnabled = true;
let isProcessingTurn = false;

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  renderLanguageGrid();
  bindOnboardingEvents();
  bindWorkspaceEvents();

  const saved = getProfile();
  if (saved.onboarded) {
    enterWorkspace();
  } else {
    showView('onboarding');
    applyTranslations(saved.languageCode);
  }
});

function initTheme() {
  const savedTheme = localStorage.getItem('dekhosuno_theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  const next = current === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('dekhosuno_theme', next);
}

function showView(viewName) {
  const onboard = document.getElementById('onboarding-view');
  const home = document.getElementById('home-view');
  if (viewName === 'home') {
    onboard.classList.add('hidden');
    home.classList.remove('hidden');
  } else {
    home.classList.add('hidden');
    onboard.classList.remove('hidden');
  }
}

function renderLanguageGrid() {
  const grid = document.getElementById('language-grid');
  grid.innerHTML = LANGUAGES.map(
    (lang) => `
      <button type="button" class="lang-pill ${draftProfile.languageCode === lang.code ? 'selected' : ''}" data-code="${lang.code}" data-name="${lang.latin}">
        <span class="native">${lang.native}</span>
        <span class="latin">${lang.latin}</span>
      </button>
    `
  ).join('');

  grid.querySelectorAll('.lang-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      grid.querySelectorAll('.lang-pill').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      draftProfile.languageCode = btn.dataset.code;
      draftProfile.languageName = btn.dataset.name;
      applyTranslations(draftProfile.languageCode);
    });
  });
}

function applyTranslations(langCode) {
  const dict = langCode === 'en' ? UI_STRINGS.en : UI_STRINGS.hi;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  });
  updateStepUI();
}

function updateStepUI() {
  document.querySelectorAll('.onboard-step').forEach((sec) => {
    sec.classList.toggle('active', Number(sec.dataset.step) === currentStep);
  });

  const progress = document.getElementById('onboard-progress');
  progress.style.width = `${currentStep * 20}%`;

  const backBtn = document.getElementById('onboard-back-btn');
  const nextBtn = document.getElementById('onboard-next-btn');
  backBtn.classList.toggle('hidden', currentStep === 1);

  if (currentStep === 5) {
    const customName = document.getElementById('ai-name-input').value.trim() || draftProfile.aiName || 'DekhoSuno';
    nextBtn.textContent = draftProfile.languageCode === 'en' ? `Start Using ${customName} →` : `${customName} शुरू करें →`;
  } else {
    nextBtn.textContent = draftProfile.languageCode === 'en' ? 'Continue →' : 'आगे बढ़ें →';
  }
}

function bindOnboardingEvents() {
  document.getElementById('onboard-theme-btn').addEventListener('click', toggleTheme);

  document.getElementById('onboard-skip-btn').addEventListener('click', () => {
    const chosenName = document.getElementById('ai-name-input').value.trim() || draftProfile.aiName || 'DekhoSuno';
    saveProfile({
      ...draftProfile,
      aiName: chosenName,
      onboarded: true
    });
    enterWorkspace();
  });

  document.getElementById('onboard-back-btn').addEventListener('click', () => {
    if (currentStep > 1) {
      currentStep -= 1;
      updateStepUI();
    }
  });

  document.getElementById('onboard-next-btn').addEventListener('click', () => {
    if (currentStep < 5) {
      currentStep += 1;
      updateStepUI();
      return;
    }

    const aiName = document.getElementById('ai-name-input').value.trim() || draftProfile.aiName || 'DekhoSuno';
    const userName = document.getElementById('user-name-input').value.trim();
    const city = document.getElementById('user-city-input').value.trim();

    saveProfile({
      ...draftProfile,
      aiName,
      userName,
      city,
      onboarded: true
    });

    enterWorkspace();
  });

  document.querySelectorAll('#ai-name-suggestions .choice-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ai-name-suggestions .choice-pill').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      document.getElementById('ai-name-input').value = btn.dataset.value;
      draftProfile.aiName = btn.dataset.value;
    });
  });

  document.querySelectorAll('#age-group-chips .choice-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#age-group-chips .choice-pill').forEach((b) => b.classList.remove('selected'));
      btn.classList.add('selected');
      draftProfile.ageGroup = btn.dataset.value;
    });
  });

  document.querySelectorAll('#style-cards .select-card').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('#style-cards .select-card').forEach((c) => c.classList.remove('selected'));
      card.classList.add('selected');
      draftProfile.style = card.dataset.value;
    });
  });

  document.querySelectorAll('#help-needs-chips .choice-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.classList.toggle('selected');
      draftProfile.helpNeeds = Array.from(document.querySelectorAll('#help-needs-chips .choice-pill.selected')).map(
        (b) => b.dataset.value
      );
    });
  });

  document.querySelectorAll('.voice-fill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetInput = document.getElementById(btn.dataset.target);
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec || !targetInput) return;
      const rec = new SpeechRec();
      rec.lang = getBcp47(draftProfile.languageCode);
      rec.onresult = (e) => {
        const val = e.results?.[0]?.[0]?.transcript?.trim();
        if (val) targetInput.value = val;
      };
      rec.start();
    });
  });
}

function enterWorkspace() {
  const profile = getProfile();
  document.body.classList.toggle('senior-mode', profile.ageGroup === '60+');
  applyTranslations(profile.languageCode);
  refreshIdentityUI(profile);
  refreshSavedMemoryDrawer();
  showView('home');

  if (micEnabled) {
    startAlwaysOnListener({
      getProfile,
      onTranscript: (text) => handleUserQuery(text),
      onStateChange: updateVoiceUIState
    });
  }
}

function refreshIdentityUI(profile = getProfile()) {
  document.getElementById('header-ai-name').textContent = profile.aiName || 'DekhoSuno';
  document.getElementById('drawer-ai-name').value = profile.aiName || 'DekhoSuno';

  const greetingEl = document.getElementById('welcome-greeting');
  const subEl = document.getElementById('welcome-subtitle');
  const who = profile.userName ? `${profile.userName}` : '';

  if (profile.languageCode === 'en') {
    greetingEl.textContent = who
      ? `Namaste ${who}, I am ${profile.aiName}.`
      : `Namaste, I am ${profile.aiName}.`;
    subEl.textContent = 'Speak freely or choose an option below—I am listening.';
  } else {
    greetingEl.textContent = who
      ? `नमस्ते ${who}, मैं ${profile.aiName} हूँ।`
      : `नमस्ते, मैं ${profile.aiName} हूँ।`;
    subEl.textContent = 'बोलिए या नीचे से चुनिए—मैं सुन रहा हूँ।';
  }
}

function updateVoiceUIState(state) {
  const orb = document.getElementById('voice-orb');
  const dot = document.getElementById('mic-status-dot');
  const micBtn = document.getElementById('dock-mic-btn');
  const micLabel = document.getElementById('mic-state-label');
  const typeStopIcon = document.getElementById('type-stop-icon');
  const typeStopLabel = document.getElementById('type-stop-label');
  const profile = getProfile();

  orb.classList.remove('listening', 'speaking');
  dot.classList.remove('live', 'busy');
  micBtn.classList.remove('muted');

  if (state === 'speaking') {
    orb.classList.add('speaking');
    dot.classList.add('busy');
    micLabel.textContent = profile.languageCode === 'en' ? 'Speaking' : 'बोल रहा हूँ';
    typeStopIcon.textContent = '⏹️';
    typeStopLabel.textContent = profile.languageCode === 'en' ? 'Stop' : 'रुकें';
  } else if (state === 'muted') {
    micBtn.classList.add('muted');
    micLabel.textContent = profile.languageCode === 'en' ? 'Muted' : 'बंद है';
    typeStopIcon.textContent = '⌨️';
    typeStopLabel.textContent = profile.languageCode === 'en' ? 'Type' : 'लिखें';
  } else {
    orb.classList.add('listening');
    dot.classList.add('live');
    micLabel.textContent = profile.languageCode === 'en' ? 'Listening' : 'सुन रहा हूँ';
    typeStopIcon.textContent = '⌨️';
    typeStopLabel.textContent = profile.languageCode === 'en' ? 'Type' : 'लिखें';
  }
}

function bindWorkspaceEvents() {
  document.getElementById('home-theme-btn').addEventListener('click', toggleTheme);

  document.querySelectorAll('.quick-card').forEach((card) => {
    card.addEventListener('click', () => {
      const action = card.dataset.action;
      if (action === 'scan_medicine') {
        handleUserQuery('कृपया कैमरा खोलकर यह दवाई या कागज़ पढ़िए और बताइए।');
      } else if (action === 'kahaan_rakha') {
        handleUserQuery('मेरी रखी हुई चीज़ों की सूची दिखाएं या बताएं मैंने क्या कहाँ रखा है।');
      } else if (action === 'scam_check') {
        const textBar = document.getElementById('text-input-bar');
        textBar.classList.remove('hidden');
        const input = document.getElementById('chat-text-input');
        input.placeholder = 'संदिग्ध SMS या लिंक यहाँ पेस्ट करें...';
        input.focus();
      } else if (action === 'weather_aqi') {
        const profile = getProfile();
        const city = profile.city || 'मेरे शहर';
        handleUserQuery(`आज ${city} में मौसम और हवा (AQI) कैसी है? क्या बाहर टहलना सुरक्षित है?`);
      }
    });
  });

  document.getElementById('dock-camera-btn').addEventListener('click', () => {
    if (isCameraOpen()) {
      stopCamera('user_closed');
    } else {
      handleUserQuery('कैमरा खोलकर सामने जो है उसे पढ़कर या पहचान कर बताइए।');
    }
  });

  document.getElementById('close-camera-btn').addEventListener('click', () => stopCamera('user_closed'));
  document.getElementById('torch-toggle-btn').addEventListener('click', async () => {
    await toggleTorch();
  });
  document.getElementById('capture-now-btn').addEventListener('click', async () => {
    await captureImmediately('ocr_document');
  });

  document.getElementById('dock-mic-btn').addEventListener('click', () => {
    micEnabled = !micEnabled;
    if (micEnabled) {
      startAlwaysOnListener({
        getProfile,
        onTranscript: (text) => handleUserQuery(text),
        onStateChange: updateVoiceUIState
      });
    } else {
      stopSpeaking();
      stopAlwaysOnListener(updateVoiceUIState);
    }
  });

  document.getElementById('dock-type-stop-btn').addEventListener('click', () => {
    if (isAssistantSpeaking()) {
      stopSpeaking(updateVoiceUIState);
      return;
    }
    const textBar = document.getElementById('text-input-bar');
    textBar.classList.toggle('hidden');
    if (!textBar.classList.contains('hidden')) {
      document.getElementById('chat-text-input').focus();
    }
  });

  const sendText = () => {
    const input = document.getElementById('chat-text-input');
    const val = input.value.trim();
    if (!val) return;
    input.value = '';
    document.getElementById('text-input-bar').classList.add('hidden');
    handleUserQuery(val);
  };

  document.getElementById('send-text-btn').addEventListener('click', sendText);
  document.getElementById('chat-text-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') sendText();
  });

  const drawer = document.getElementById('settings-drawer');
  const openDrawer = () => {
    refreshSavedMemoryDrawer();
    drawer.classList.remove('hidden');
    drawer.setAttribute('aria-hidden', 'false');
  };
  const closeDrawer = () => {
    drawer.classList.add('hidden');
    drawer.setAttribute('aria-hidden', 'true');
  };

  document.getElementById('menu-drawer-btn').addEventListener('click', openDrawer);
  document.getElementById('ai-identity-pill').addEventListener('click', openDrawer);
  document.getElementById('close-drawer-btn').addEventListener('click', closeDrawer);
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer) closeDrawer();
  });

  document.getElementById('save-ai-name-btn').addEventListener('click', () => {
    const val = document.getElementById('drawer-ai-name').value.trim();
    if (!val) return;
    const updated = saveProfile({ aiName: val });
    refreshIdentityUI(updated);
    closeDrawer();
  });

  document.getElementById('reopen-onboard-btn').addEventListener('click', () => {
    closeDrawer();
    currentStep = 1;
    draftProfile = getProfile();
    renderLanguageGrid();
    updateStepUI();
    showView('onboarding');
  });

  document.getElementById('clear-all-data-btn').addEventListener('click', () => {
    clearAllLocalData();
    conversationHistory = [];
    document.getElementById('message-list').innerHTML = '';
    document.getElementById('welcome-hero').classList.remove('hidden');
    refreshSavedMemoryDrawer();
    closeDrawer();
    speakText('सारा डेटा सुरक्षित रूप से मिटा दिया गया है।', getProfile(), updateVoiceUIState);
  });
}

function refreshSavedMemoryDrawer() {
  const mem = getMemoryStore();
  const entries = Object.entries(mem.kahaan_rakha || {});
  document.getElementById('saved-count-badge').textContent = String(entries.length);

  const list = document.getElementById('saved-items-list');
  if (entries.length === 0) {
    list.innerHTML = '<li>अभी तक कोई चीज़ सेव नहीं की गई है।</li>';
    return;
  }

  list.innerHTML = entries
    .map(
      ([key, val]) =>
        `<li><strong>${val.item || key}</strong>: ${val.location} <br/><small style="color:var(--text-secondary)">${val.saved_at || ''}</small></li>`
    )
    .join('');
}

async function handleUserQuery(userText) {
  const clean = (userText || '').trim();
  if (!clean) return;

  if (/^(रुकें?|रुको|चुप|stop|ruko|quiet)$/i.test(clean)) {
    stopSpeaking(updateVoiceUIState);
    return;
  }
  if (/^(कैमरा बंद|camera band|close camera)$/i.test(clean)) {
    stopCamera('voice_closed');
    return;
  }
  if (/^(टॉर्च चलाओ|torch on|flashlight on)$/i.test(clean)) {
    await toggleTorch();
    return;
  }

  if (isProcessingTurn) return;
  isProcessingTurn = true;

  const profile = getProfile();
  document.getElementById('welcome-hero').classList.add('hidden');
  appendMessage('user', profile.userName || 'आप', clean);
  conversationHistory.push({ role: 'user', content: clean });

  if (conversationHistory.length > 14) {
    conversationHistory = conversationHistory.slice(-14);
  }

  setToolActivity(true, profile.languageCode === 'en' ? 'Thinking...' : 'सोच रहा हूँ...');

  try {
    let steps = 0;
    let finalReply = '';

    while (steps < 4) {
      steps += 1;
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'chat',
          messages: conversationHistory,
          profile,
          fastRoute: clean.length < 25 && steps === 1 && !/मौसम|weather|दवाई|medicine|कहाँ|where|स्कैम|scam/i.test(clean)
        })
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error || 'Network error');
      }

      if (Array.isArray(data.toolCalls) && data.toolCalls.length > 0) {
        conversationHistory.push(
          data.rawAssistantMessage || {
            role: 'assistant',
            content: data.reply || ''
          }
        );

        for (const call of data.toolCalls) {
          setToolActivity(true, formatToolStatus(call.name, profile.languageCode));
          const toolOutput = await executeClientTool(call.name, call.arguments, {
            onRenameAI: (newName) => refreshIdentityUI({ ...getProfile(), aiName: newName }),
            onMemoryUpdated: refreshSavedMemoryDrawer,
            onActivateCamera: (mode, autoOff) =>
              runCameraScan(mode, autoOff, (hint) => speakText(hint, profile, updateVoiceUIState))
          });

          conversationHistory.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.name,
            content: JSON.stringify(toolOutput)
          });
        }
        continue;
      }

      finalReply = data.reply || '';
      if (finalReply) {
        conversationHistory.push({ role: 'assistant', content: finalReply });
      }
      break;
    }

    setToolActivity(false);

    if (finalReply) {
      const isWarning = /सावधान|फ़र्ज़ी|फर्जी|scam|expired|समाप्त|खराब|warning/i.test(finalReply);
      appendMessage('assistant', profile.aiName, finalReply, isWarning);
      speakText(finalReply, profile, updateVoiceUIState, { getProfile, onTranscript: (t) => handleUserQuery(t), onStateChange: updateVoiceUIState });
    }
  } catch (err) {
    setToolActivity(false);
    const fallbackMsg =
      profile.languageCode === 'en'
        ? 'Sorry, there was a brief network issue. Please try again.'
        : 'माफ़ कीजिए, नेटवर्क में थोड़ी दिक्कत आई। कृपया दोबारा बोलें।';
    appendMessage('assistant', profile.aiName, fallbackMsg, true);
    speakText(fallbackMsg, profile, updateVoiceUIState);
  } finally {
    isProcessingTurn = false;
  }
}

function formatToolStatus(toolName, lang) {
  const isEn = lang === 'en';
  const map = {
    inspect_system_capabilities: isEn ? 'Checking system capabilities...' : 'सिस्टम की जाँच हो रही है...',
    list_saved_items: isEn ? 'Checking saved items index...' : 'याददाश्त की सूची देख रहा हूँ...',
    get_full_item_details: isEn ? 'Fetching saved location...' : 'सही जगह निकाल रहा हूँ...',
    set_assistant_name: isEn ? 'Updating my name...' : 'मेरा नया नाम सेव हो रहा है...',
    activate_camera: isEn ? 'Opening camera safely...' : 'कैमरा चालू हो रहा है...',
    save_kahaan_rakha: isEn ? 'Saving item location...' : 'जगह याद रख रहा हूँ...',
    trigger_family_relay: isEn ? 'Preparing family alert...' : 'परिवार को संदेश तैयार हो रहा है...'
  };
  return map[toolName] || (isEn ? 'Working...' : 'काम हो रहा है...');
}

function setToolActivity(visible, text = '') {
  const bar = document.getElementById('tool-activity-bar');
  const label = document.getElementById('tool-activity-text');
  if (visible) {
    label.textContent = text;
    bar.classList.remove('hidden');
  } else {
    bar.classList.add('hidden');
  }
}

function appendMessage(role, sender, text, isAlert = false) {
  const list = document.getElementById('message-list');
  const card = document.createElement('article');
  card.className = `msg-card ${role}${isAlert ? ' alert' : ''}`;

  const meta = document.createElement('span');
  meta.className = 'msg-meta';
  meta.textContent = sender;

  const body = document.createElement('p');
  body.textContent = text;

  card.appendChild(meta);
  card.appendChild(body);
  list.appendChild(card);

  const stage = document.getElementById('chat-stage');
  stage.scrollTop = stage.scrollHeight;
}
