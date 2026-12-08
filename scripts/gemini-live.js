const LIVE_WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';

let activeWs = null;
let playbackCtx = null;
let nextPlayTime = 0;
let activeSources = [];
let isPlayingAudio = false;
let idleCloseTimer = null;

export function isLivePlaying() {
  return isPlayingAudio;
}

export function stopLivePlayback(onStateChange, isListening = true) {
  activeSources.forEach((src) => {
    try { src.stop(); } catch (_) {}
  });
  activeSources = [];
  nextPlayTime = 0;
  isPlayingAudio = false;
  closeLiveSocket();
  if (typeof onStateChange === 'function') {
    onStateChange(isListening ? 'listening' : 'muted');
  }
}

export function closeLiveSocket() {
  clearTimeout(idleCloseTimer);
  idleCloseTimer = null;
  if (activeWs) {
    try { activeWs.close(); } catch (_) {}
    activeWs = null;
  }
}

function getIstTimestamp() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(new Date()) + ' IST';
}

function buildCompactSystemInstruction(profile = {}, savedMemory = {}, recentHistory = []) {
  const aiName = profile.aiName || 'DekhoSuno';
  const userName = profile.userName || 'User';
  const lang = profile.languageName || 'Hindi';
  const city = profile.city || 'Noida';
  const memEntries = Object.entries(savedMemory.kahaan_rakha || {});
  const memText = memEntries.length
    ? memEntries.map(([k, v]) => `${v.item || k}: ${v.location}`).join('; ')
    : 'None';

  const historySummary = recentHistory
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : aiName}: ${String(m.content || '').slice(0, 140)}`)
    .join('\n');

  return `You are "${aiName}", a helpful personal assistant.
Current IST Time & Date: ${getIstTimestamp()}. Always compute dates strictly from this timestamp.
User: ${userName} | City: ${city} | Language: ${lang}
Saved Memory: ${memText}
Recent Context:
${historySummary || 'New conversation.'}

Rules:
- Respond directly in ${lang} in clear, natural spoken phrasing.
- Use Google Search for live weather, AQI, news, or facts.
- Call activate_camera if asked to open camera, read medicine/text, or identify something.
- Call save_kahaan_rakha if asked to remember where something is kept.`;
}

const LIVE_TOOLS = [
  
  {
    functionDeclarations: [
      {
        name: 'activate_camera',
        description: 'Open smartphone camera to read medicine, text, or objects.',
        parameters: {
          type: 'OBJECT',
          properties: {
            mode: { type: 'STRING' },
            auto_off_seconds: { type: 'NUMBER' }
          },
          required: ['mode']
        }
      },
      {
        name: 'save_kahaan_rakha',
        description: 'Save where the user kept an item.',
        parameters: {
          type: 'OBJECT',
          properties: {
            item_name: { type: 'STRING' },
            location_note: { type: 'STRING' }
          },
          required: ['item_name', 'location_note']
        }
      },
      {
        name: 'set_assistant_name',
        description: 'Rename the assistant.',
        parameters: {
          type: 'OBJECT',
          properties: { custom_name: { type: 'STRING' } },
          required: ['custom_name']
        }
      }
    ]
  }
];

function enqueuePcm24k(base64Pcm, onStateChange) {
  if (!playbackCtx) {
    playbackCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
  }
  if (playbackCtx.state === 'suspended') {
    playbackCtx.resume().catch(() => {});
  }

  const bin = atob(base64Pcm);
  const len = bin.length / 2;
  const float32 = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const lo = bin.charCodeAt(i * 2);
    const hi = bin.charCodeAt(i * 2 + 1);
    let val = (hi << 8) | lo;
    if (val >= 0x8000) val -= 0x10000;
    float32[i] = val / 32768;
  }

  const buffer = playbackCtx.createBuffer(1, len, 24000);
  buffer.getChannelData(0).set(float32);

  const src = playbackCtx.createBufferSource();
  src.buffer = buffer;
  src.connect(playbackCtx.destination);

  const now = playbackCtx.currentTime;
  if (nextPlayTime < now) nextPlayTime = now + 0.04;
  src.start(nextPlayTime);
  nextPlayTime += buffer.duration;

  isPlayingAudio = true;
  if (typeof onStateChange === 'function') onStateChange('speaking');
  activeSources.push(src);

  src.onended = () => {
    activeSources = activeSources.filter((s) => s !== src);
    if (activeSources.length === 0) {
      isPlayingAudio = false;
      if (typeof onStateChange === 'function') onStateChange('listening');
    }
  };
}

async function mintSingleUseToken() {
  const resp = await fetch('/api/live-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`Token HTTP ${resp.status}: ${errBody}`);
  }
  return resp.json();
}

export async function runLiveBurst({
  pcmBase64Chunks = [],
  textPrompt = '',
  imageBase64 = '',
  profile = {},
  savedMemory = {},
  recentHistory = [],
  onUserTranscript,
  onAssistantText,
  onToolCall,
  onStateChange
}) {
  closeLiveSocket();

  const models = ['models/gemini-2.5-flash-native-audio-latest', 'models/gemini-2.5-flash-native-audio-preview-09-2025'];
  let modelIdx = 0;

  const attemptModel = async () => {
    const { token } = await mintSingleUseToken();
    const modelName = models[modelIdx];

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${LIVE_WS_BASE}?access_token=${encodeURIComponent(token)}`);
      activeWs = ws;

      let assistantTextAcc = '';
      let userTextAcc = '';
      let gotSetupComplete = false;
      let settled = false;
      const isAudioBurst = pcmBase64Chunks.length > 0 && !textPrompt;

      const safetyTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          closeLiveSocket();
          reject(new Error('Gemini Live turn timed out'));
        }
      }, 18000);

      ws.onopen = () => {
        const setupPayload = {
          model: modelName,
          generationConfig: {
            responseModalities: ['AUDIO'],
            thinkingConfig: { thinkingBudget: 0 },
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Aoede' }
              }
            }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: buildCompactSystemInstruction(profile, savedMemory, recentHistory) }]
          },
          tools: LIVE_TOOLS
        };

        // Disable server auto-VAD on pre-recorded bursts so activityStart/activityEnd commits immediately
        if (isAudioBurst) {
          setupPayload.realtimeInputConfig = {
            automaticActivityDetection: { disabled: true }
          };
        }

        ws.send(JSON.stringify({ setup: setupPayload }));
      };

      ws.onmessage = async (event) => {
        let msg;
        try {
          const raw = event.data instanceof Blob ? await event.data.text() : event.data;
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.setupComplete && !gotSetupComplete) {
          gotSetupComplete = true;

          if (imageBase64) {
            ws.send(
              JSON.stringify({
                realtimeInput: {
                  video: { mimeType: 'image/jpeg', data: imageBase64 }
                }
              })
            );
          }

          if (isAudioBurst) {
            ws.send(JSON.stringify({ realtimeInput: { activityStart: {} } }));
            for (const b64 of pcmBase64Chunks) {
              ws.send(
                JSON.stringify({
                  realtimeInput: {
                    audio: { mimeType: 'audio/pcm;rate=16000', data: b64 }
                  }
                })
              );
            }
            ws.send(JSON.stringify({ realtimeInput: { activityEnd: {} } }));
          } else if (textPrompt) {
            ws.send(
              JSON.stringify({
                clientContent: {
                  turns: [{ role: 'user', parts: [{ text: textPrompt }] }],
                  turnComplete: true
                }
              })
            );
          }
          return;
        }

        if (msg.toolCall?.functionCalls?.length) {
          const responses = [];
          for (const fc of msg.toolCall.functionCalls) {
            const out = typeof onToolCall === 'function' ? await onToolCall(fc.name, fc.args || {}) : { ok: true };
            responses.push({ id: fc.id, name: fc.name, response: out });
          }
          ws.send(JSON.stringify({ toolResponse: { functionResponses: responses } }));
          return;
        }

        const sc = msg.serverContent;
        if (!sc) return;

        if (sc.inputTranscription?.text) {
          userTextAcc += sc.inputTranscription.text;
          if (typeof onUserTranscript === 'function') onUserTranscript(userTextAcc.trim());
        }

        if (sc.outputTranscription?.text) {
          assistantTextAcc += sc.outputTranscription.text;
          if (typeof onAssistantText === 'function') onAssistantText(assistantTextAcc.trim(), false);
        }

        const parts = sc.modelTurn?.parts || [];
        for (const p of parts) {
          if (p.inlineData?.data && p.inlineData?.mimeType?.startsWith('audio/pcm')) {
            enqueuePcm24k(p.inlineData.data, onStateChange);
          } else if (p.text && !p.thought) {
            assistantTextAcc += p.text;
            if (typeof onAssistantText === 'function') onAssistantText(assistantTextAcc.trim(), false);
          }
        }

        if (sc.turnComplete) {
          clearTimeout(safetyTimeout);
          if (typeof onAssistantText === 'function' && assistantTextAcc.trim()) {
            onAssistantText(assistantTextAcc.trim(), true);
          }
          idleCloseTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              closeLiveSocket();
              resolve({ userText: userTextAcc.trim(), assistantText: assistantTextAcc.trim() });
            }
          }, 350);
        }
      };

      ws.onerror = () => {
        clearTimeout(safetyTimeout);
        if (!settled) {
          settled = true;
          closeLiveSocket();
          reject(new Error(`WebSocket error on ${modelName}`));
        }
      };

      ws.onclose = (ev) => {
        clearTimeout(safetyTimeout);
        if (settled) return;
        settled = true;
        if (!assistantTextAcc && !userTextAcc) {
          reject(new Error(`Live closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`));
        } else {
          resolve({ userText: userTextAcc.trim(), assistantText: assistantTextAcc.trim() });
        }
      };
    });
  };

  while (modelIdx < models.length) {
    try {
      return await attemptModel();
    } catch (err) {
      modelIdx += 1;
      if (modelIdx >= models.length) throw err;
    }
  }
}
