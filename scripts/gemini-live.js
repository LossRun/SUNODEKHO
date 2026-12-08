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

  return `You are "${aiName}", an intelligent, concise personal assistant.
Current IST Time & Date: ${getIstTimestamp()}. Always compute dates strictly from this timestamp.
User: ${userName} | City: ${city} | Language: ${lang}
Saved Memory: ${memText}
Recent Context:
${historySummary || 'New conversation.'}

Rules:
- Respond directly in ${lang} in clear, natural spoken phrasing (short unless detail is requested).
- Use Google Search for live weather, AQI, news, or facts.
- Call activate_camera if asked to open camera, read medicine/text, or identify something.
- Call save_kahaan_rakha if asked to remember where something is kept.`;
}

const LIVE_TOOLS = [
  { googleSearch: {} },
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

/**
 * Opens an ephemeral Gemini Live session for ONE speech burst (or text/image turn),
 * streams audio + response, executes any tool call, and auto-closes immediately after turnComplete.
 */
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

  const tokResp = await fetch('/api/live-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  if (!tokResp.ok) throw new Error('Live token unavailable');
  const { token, models = ['models/gemini-4-live', 'models/gemini-3.8-live'] } = await tokResp.json();

  let modelIdx = 0;

  return new Promise((resolve, reject) => {
    const connectModel = () => {
      const modelName = models[modelIdx];
      const ws = new WebSocket(`${LIVE_WS_BASE}?access_token=${encodeURIComponent(token)}`);
      activeWs = ws;

      let assistantTextAcc = '';
      let userTextAcc = '';
      let gotSetupComplete = false;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: modelName,
              generationConfig: {
                responseModalities: ['AUDIO'],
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
            }
          })
        );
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

          // 1. Optional single camera frame
          if (imageBase64) {
            ws.send(
              JSON.stringify({
                realtimeInput: {
                  video: { mimeType: 'image/jpeg', data: imageBase64 }
                }
              })
            );
          }

          // 2. Stream buffered 16kHz PCM audio chunks
          for (const b64 of pcmBase64Chunks) {
            ws.send(
              JSON.stringify({
                realtimeInput: {
                  audio: { mimeType: 'audio/pcm;rate=16000', data: b64 }
                }
              })
            );
          }

          // 3. Signal end of user turn
          if (textPrompt) {
            ws.send(
              JSON.stringify({
                clientContent: {
                  turns: [{ role: 'user', parts: [{ text: textPrompt }] }],
                  turnComplete: true
                }
              })
            );
          } else {
            ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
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
          } else if (p.text) {
            assistantTextAcc += p.text;
            if (typeof onAssistantText === 'function') onAssistantText(assistantTextAcc.trim(), false);
          }
        }

        if (sc.turnComplete) {
          if (typeof onAssistantText === 'function' && assistantTextAcc.trim()) {
            onAssistantText(assistantTextAcc.trim(), true);
          }
          // Close socket immediately after turn completes so ZERO idle quota is used
          idleCloseTimer = setTimeout(() => {
            closeLiveSocket();
            resolve({ userText: userTextAcc.trim(), assistantText: assistantTextAcc.trim() });
          }, 400);
        }
      };

      ws.onerror = () => {
        if (!gotSetupComplete && modelIdx + 1 < models.length) {
          modelIdx += 1;
          connectModel();
        } else {
          closeLiveSocket();
          reject(new Error('Gemini Live socket failed'));
        }
      };

      ws.onclose = () => {
        if (gotSetupComplete) {
          resolve({ userText: userTextAcc.trim(), assistantText: assistantTextAcc.trim() });
        }
      };
    };

    connectModel();
  });
}
