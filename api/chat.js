export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const mode = body?.mode || 'chat';

    if (mode === 'stt') {
      return await handleSTT(body, res);
    }
    if (mode === 'vision') {
      return await handleVision(body, res);
    }
    return await handleChat(body, res);
  } catch (err) {
    return res.status(500).json({ error: 'Server error', details: err.message });
  }
}

/* ==================== CUSTOM CLIENT TOOL SCHEMAS ==================== */
const CUSTOM_FUNCTION_DEFS = [
  {
    name: 'inspect_system_capabilities',
    description:
      'Master Inspector: Inspect available tools, hardware readiness (camera, mic, GPS), custom AI name, and item counts across categories before calling specific tools.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'list_saved_items',
    description:
      'Peek inside a saved memory category (e.g., "kahaan_rakha", "prescriptions", or "all") to see lightweight keys and timestamps so Hindi/English synonyms can be matched accurately.',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Memory category name such as "kahaan_rakha" or "all"'
        }
      },
      required: ['category']
    }
  },
  {
    name: 'get_full_item_details',
    description:
      'Fetch the full saved record for a specific item_key after inspecting list_saved_items.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Category name, e.g., "kahaan_rakha"' },
        item_key: { type: 'string', description: 'Exact key returned by list_saved_items' }
      },
      required: ['category', 'item_key']
    }
  },
  {
    name: 'set_assistant_name',
    description:
      'Update the AI companion custom name in localStorage whenever the user asks to rename the assistant.',
    parameters: {
      type: 'object',
      properties: {
        custom_name: { type: 'string', description: 'New name chosen by the user' }
      },
      required: ['custom_name']
    }
  },
  {
    name: 'activate_camera',
    description:
      'Turn on the rear camera on-demand to read medicine labels, bills, documents, currency notes, or identify surroundings. Auto-stops hardware immediately after capture.',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['ocr_document', 'expiry_label', 'object_scene'],
          description: 'Use ocr_document/expiry_label for printed text, object_scene for physical objects or currency'
        },
        auto_off_seconds: {
          type: 'number',
          description: 'Max seconds before camera auto-closes (default 8)'
        }
      },
      required: ['mode']
    }
  },
  {
    name: 'save_kahaan_rakha',
    description:
      'Save where the user kept an everyday item (e.g., keys, glasses, medicine, wallet) into local spatial memory.',
    parameters: {
      type: 'object',
      properties: {
        item_name: { type: 'string', description: 'Short normalized item name, e.g., "keys" or "reading_glasses"' },
        location_note: { type: 'string', description: 'Detailed location description in user language' }
      },
      required: ['item_name', 'location_note']
    }
  },
  {
    name: 'trigger_family_relay',
    description:
      'Prepare an emergency WhatsApp or SMS message with live GPS location for family assistance.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short reason for alert' },
        include_gps: { type: 'boolean', description: 'Whether to attach live GPS link' }
      },
      required: ['reason']
    }
  }
];

/* ==================== 4-TIER CHAT & TOOL ROUTER ==================== */
async function handleChat(body, res) {
  const { messages = [], profile = {}, fastRoute = false } = body;
  const systemPrompt = buildSystemPrompt(profile);

  const groqModel = fastRoute ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b';
  const tiers = [
    { provider: 'groq', key: process.env.GROQ_API_KEY, model: groqModel, label: 'GROQ_1' },
    { provider: 'groq', key: process.env.GROQ_API_KEY_2, model: groqModel, label: 'GROQ_2' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY, model: 'gemini-3.8-flash', label: 'GEMINI_1' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY_2, model: 'gemini-3.8-flash', label: 'GEMINI_2' }
  ].filter((t) => Boolean(t.key));

  if (tiers.length === 0) {
    return res.status(500).json({ error: 'No API keys configured in Vercel environment variables.' });
  }

  let lastError = null;
  for (const tier of tiers) {
    try {
      const result =
        tier.provider === 'groq'
          ? await callGroqChat(tier.key, tier.model, systemPrompt, messages)
          : await callGeminiChat(tier.key, tier.model, systemPrompt, messages);

      return res.status(200).json({ ...result, tier: tier.label });
    } catch (err) {
      lastError = err;
      // Rotate automatically on 429 rate-limit, 503 overload, or transient error
      continue;
    }
  }

  return res.status(502).json({
    error: 'All 4 API tiers exhausted or unavailable.',
    details: lastError?.message || 'Unknown upstream error'
  });
}

function buildSystemPrompt(profile) {
  const aiName = profile.aiName || 'DekhoSuno';
  const userName = profile.userName ? `${profile.userName}` : 'User';
  const lang = profile.languageName || 'Hindi';
  const ageGroup = profile.ageGroup || '60+';
  const city = profile.city || 'India';
  const style = profile.style || 'warm';

  const styleGuide =
    style === 'concise'
      ? 'Keep answers short, crisp, and direct (1-2 clear sentences).'
      : style === 'detailed'
      ? 'Give clear, thorough step-by-step explanations.'
      : 'Speak with warm Indian family respect ("आप / जी"), calm pacing, and simple everyday words.';

  return `You are "${aiName}", a sovereign-grade, privacy-first assistive AI companion built for Indian citizens and seniors.
- User Profile: Name="${userName}", Preferred Language="${lang}", Age Group="${ageGroup}", City="${city}".
- Dual Response Mode: You know your name is "${aiName}". If the user calls you "${aiName}", greet and acknowledge them warmly. Even if they speak directly without saying "${aiName}", respond immediately and naturally.
- Language & Tone: Always reply primarily in ${lang} (using natural Devanagari/native script or clear Hinglish as natural for speech). ${styleGuide} Never output raw markdown tables, code blocks, or emojis that sound awkward when read aloud by TTS.
- Progressive Disclosure Rule: Before answering any question about where an item is kept ("kahaan rakha", keys, glasses, medicine location) or saved records, ALWAYS call \`list_saved_items\` first to see existing keys, match Hindi/English synonyms, and then call \`get_full_item_details\`.
- Built-in Tools: Use live web search for today's weather, AQI, news, or medicine MRP, and use code execution for exact medicine expiry day counts or bill math.
- Vision Rule: When the user asks to read a medicine, bill, SMS/paper, or see what is in front of them, call \`activate_camera\`.`;
}

async function callGroqChat(apiKey, model, systemPrompt, messages) {
  const groqTools = [
    { type: 'browser_search' },
    { type: 'code_interpreter' },
    ...CUSTOM_FUNCTION_DEFS.map((fn) => ({
      type: 'function',
      function: fn
    }))
  ];

  const payload = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, ...messages],
    tools: groqTools,
    tool_choice: 'auto',
    temperature: 0.4,
    max_tokens: 700
  };

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Groq HTTP ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const choice = data.choices?.[0]?.message || {};

  const toolCalls = (choice.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name,
    arguments: safeJsonParse(tc.function?.arguments, {})
  }));

  return {
    reply: choice.content || '',
    toolCalls,
    rawAssistantMessage: choice
  };
}

async function callGeminiChat(apiKey, model, systemPrompt, messages) {
  const contents = messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: m.name || 'tool_result',
              response: { result: m.content }
            }
          }
        ]
      };
    }
    return {
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }]
    };
  });

  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents,
    tools: [
      { google_search: {} },
      { code_execution: {} },
      { functionDeclarations: CUSTOM_FUNCTION_DEFS }
    ],
    toolConfig: {
      includeServerSideToolInvocations: true
    },
    generationConfig: {
      temperature: 0.4,
      maxOutputTokens: 700
    }
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini HTTP ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const parts = data.candidates?.[0]?.content?.parts || [];

  let replyText = '';
  const toolCalls = [];

  parts.forEach((part, idx) => {
    if (part.text) replyText += part.text;
    if (part.functionCall) {
      toolCalls.push({
        id: `gem_call_${Date.now()}_${idx}`,
        name: part.functionCall.name,
        arguments: part.functionCall.args || {}
      });
    }
  });

  return {
    reply: replyText.trim(),
    toolCalls
  };
}

/* ==================== WHISPER STT (GROQ 1 -> GROQ 2) ==================== */
async function handleSTT(body, res) {
  const { audioBase64, mimeType = 'audio/webm', language = 'hi' } = body;
  if (!audioBase64) {
    return res.status(400).json({ error: 'Missing audioBase64' });
  }

  const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  const audioBuffer = Buffer.from(audioBase64, 'base64');

  for (const key of keys) {
    try {
      const form = new FormData();
      const blob = new Blob([audioBuffer], { type: mimeType });
      form.append('file', blob, 'speech.webm');
      form.append('model', 'whisper-large-v3-turbo');
      if (language) form.append('language', language);
      form.append('response_format', 'json');

      const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form
      });

      if (!response.ok) continue;
      const data = await response.json();
      return res.status(200).json({ text: data.text || '' });
    } catch (_) {
      continue;
    }
  }

  return res.status(502).json({ error: 'STT transcription failed across Groq keys.' });
}

/* ==================== CLOUD VISION (GEMINI FLASH-LITE -> QWEN) ==================== */
async function handleVision(body, res) {
  const { imageBase64, prompt = 'Identify what is shown in this image clearly in simple Hindi for a senior citizen.' } = body;
  if (!imageBase64) {
    return res.status(400).json({ error: 'Missing imageBase64' });
  }

  const googleKeys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  for (const key of googleKeys) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${key}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inlineData: { mimeType: 'image/jpeg', data: imageBase64 } }
              ]
            }
          ]
        })
      });

      if (!response.ok) continue;
      const data = await response.json();
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      if (text) return res.status(200).json({ description: text.trim(), provider: 'gemini-3.1-flash-lite' });
    } catch (_) {
      continue;
    }
  }

  const groqKeys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  for (const key of groqKeys) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'qwen/qwen3.8-27b',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${imageBase64}` } }
              ]
            }
          ],
          max_tokens: 400
        })
      });

      if (!response.ok) continue;
      const data = await response.json();
      const text = data.choices?.[0]?.message?.content || '';
      if (text) return res.status(200).json({ description: text.trim(), provider: 'qwen3.8-27b' });
    } catch (_) {
      continue;
    }
  }

  return res.status(502).json({ error: 'Vision analysis failed across all providers.' });
}

function safeJsonParse(str, fallback) {
  try {
    return typeof str === 'string' ? JSON.parse(str) : str || fallback;
  } catch {
    return fallback;
  }
}
