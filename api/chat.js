export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(200).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const mode = body?.mode || 'chat';
    if (mode === 'stt') return await handleSTT(body, res);
    if (mode === 'vision') return await handleVision(body, res);
    return await handleChat(body, res);
  } catch (err) {
    return res.status(500).json({ error: 'Server error', details: err.message });
  }
}

const CUSTOM_FUNCTION_DEFS = [
  {
    name: 'activate_camera',
    description: 'Open the smartphone camera immediately to read medicine strips, documents, bills, or identify objects.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['ocr_document', 'expiry_label', 'object_scene'] },
        auto_off_seconds: { type: 'number' }
      },
      required: ['mode']
    }
  },
  {
    name: 'save_kahaan_rakha',
    description: 'Save where the user kept an item or something they want remembered.',
    parameters: {
      type: 'object',
      properties: {
        item_name: { type: 'string' },
        location_note: { type: 'string' }
      },
      required: ['item_name', 'location_note']
    }
  },
  {
    name: 'list_saved_items',
    description: 'List saved item keys in memory.',
    parameters: { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] }
  },
  {
    name: 'get_full_item_details',
    description: 'Get full saved location details for an item_key.',
    parameters: {
      type: 'object',
      properties: { category: { type: 'string' }, item_key: { type: 'string' } },
      required: ['category', 'item_key']
    }
  },
  {
    name: 'set_assistant_name',
    description: 'Rename the assistant.',
    parameters: { type: 'object', properties: { custom_name: { type: 'string' } }, required: ['custom_name'] }
  }
];

function getIstClockContext() {
  const now = new Date();
  const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const fmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(now);
  return { formatted: `${fmt} IST`, isoDate: ist.toISOString().slice(0, 10) };
}

async function handleChat(body, res) {
  const { messages = [], profile = {}, savedMemory = {}, needsWebSearch = false } = body;
  const systemPrompt = buildSystemPrompt(profile, savedMemory);

  const tiers = [
    { provider: 'groq', key: process.env.GROQ_API_KEY, model: 'openai/gpt-oss-120b', label: 'GROQ_1' },
    { provider: 'groq', key: process.env.GROQ_API_KEY_2, model: 'openai/gpt-oss-120b', label: 'GROQ_2' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY, model: 'gemini-3.8-flash', label: 'GEMINI_1' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY_2, model: 'gemini-3.8-flash', label: 'GEMINI_2' }
  ].filter((t) => Boolean(t.key));

  if (!tiers.length) return res.status(500).json({ error: 'No API keys configured.' });

  let lastError = null;
  for (const tier of tiers) {
    try {
      const result =
        tier.provider === 'groq'
          ? await callGroqChat(tier.key, tier.model, systemPrompt, messages, needsWebSearch)
          : await callGeminiChat(tier.key, tier.model, systemPrompt, messages, needsWebSearch);
      return res.status(200).json({ ...result, tier: tier.label });
    } catch (err) {
      lastError = err;
    }
  }
  return res.status(502).json({ error: 'All API tiers failed.', details: lastError?.message });
}

function buildSystemPrompt(profile, savedMemory = {}) {
  const clock = getIstClockContext();
  const aiName = profile.aiName || 'DekhoSuno';
  const userName = profile.userName || 'Not specified';
  const lang = profile.languageName || 'Hindi';
  const city = profile.city || 'Not specified';
  const memEntries = Object.entries(savedMemory.kahaan_rakha || {});
  const memSummary = memEntries.length
    ? memEntries.map(([k, v]) => `- ${v.item || k}: ${v.location}`).join('\n')
    : 'None';

  return `You are "${aiName}", a sharp, accurate personal assistant in India.
GROUND TRUTH CURRENT DATE & TIME: ${clock.formatted} (ISO: ${clock.isoDate}).
NEVER guess or fabricate dates—always compute relative dates ("today", "tomorrow", "parso / 2 days later") strictly from ${clock.formatted}.

User Profile:
- Name: ${userName}
- Preferred Language: ${lang}
- City/Area: ${city}
- Saved Items:
${memSummary}

Rules:
- Reply directly in ${lang} with crisp, accurate facts—no filler.
- For current weather, AQI, news, or live events, use web search and align forecast days to ${clock.formatted}.
- If the user asks to open camera, scan, or read something in front of them, call \`activate_camera\`.
- If the user asks to remember where something is kept, call \`save_kahaan_rakha\`.`;
}

async function callGroqChat(apiKey, model, systemPrompt, messages, needsWebSearch) {
  const groqTools = [
    ...(needsWebSearch ? [{ type: 'browser_search' }] : []),
    ...CUSTOM_FUNCTION_DEFS.map((fn) => ({ type: 'function', function: fn }))
  ];
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      tools: groqTools,
      tool_choice: 'auto',
      temperature: 0.25,
      max_tokens: 700
    })
  });
  if (!response.ok) throw new Error(`Groq HTTP ${response.status}`);
  const data = await response.json();
  const choice = data.choices?.[0]?.message || {};
  const toolCalls = (choice.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name,
    arguments: safeJsonParse(tc.function?.arguments, {})
  }));
  return { reply: choice.content || '', toolCalls, rawAssistantMessage: choice };
}

async function callGeminiChat(apiKey, model, systemPrompt, messages, needsWebSearch) {
  const contents = messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'user', parts: [{ functionResponse: { name: m.name || 'tool', response: { result: m.content } } }] };
    }
    return {
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }]
    };
  });

  const tools = [{ functionDeclarations: CUSTOM_FUNCTION_DEFS }];
  if (needsWebSearch) tools.unshift({ google_search: {} });

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools,
        generationConfig: { temperature: 0.25, maxOutputTokens: 700 }
      })
    }
  );
  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
  const data = await response.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  let replyText = '';
  const toolCalls = [];
  parts.forEach((part, idx) => {
    if (part.text) replyText += part.text;
    if (part.functionCall) {
      toolCalls.push({ id: `gem_${Date.now()}_${idx}`, name: part.functionCall.name, arguments: part.functionCall.args || {} });
    }
  });
  return { reply: replyText.trim(), toolCalls };
}

async function handleSTT(body, res) {
  const { audioBase64, mimeType = 'audio/webm', language = 'hi' } = body;
  if (!audioBase64) return res.status(400).json({ error: 'Missing audioBase64' });
  const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  const buf = Buffer.from(audioBase64, 'base64');

  for (const key of keys) {
    try {
      const form = new FormData();
      form.append('file', new Blob([buf], { type: mimeType }), 'speech.webm');
      form.append('model', 'whisper-large-v3');
      if (language) form.append('language', language);
      form.append('prompt', 'हिन्दी और English में स्पष्ट बातचीत: मौसम, बारिश, समय, तारीख, कैमरा खोलो, दवाई, Noida, Delhi.');
      form.append('response_format', 'json');
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form
      });
      if (!r.ok) continue;
      const d = await r.json();
      return res.status(200).json({ text: d.text || '' });
    } catch (_) {}
  }
  return res.status(502).json({ error: 'STT failed' });
}

async function handleVision(body, res) {
  const { imageBase64, mimeType = 'image/jpeg', prompt = 'Read all text and identify the object clearly.' } = body;
  if (!imageBase64) return res.status(400).json({ error: 'Missing imageBase64' });

  const googleKeys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  for (const gModel of ['gemini-3.1-pro-preview', 'gemini-3.8-flash']) {
    for (const key of googleKeys) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${key}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType, data: imageBase64 } }] }],
              generationConfig: { temperature: 0.2, maxOutputTokens: 700 }
            })
          }
        );
        if (!r.ok) continue;
        const d = await r.json();
        const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
        if (text) return res.status(200).json({ description: text, provider: gModel });
      } catch (_) {}
    }
  }
  return res.status(502).json({ error: 'Vision failed' });
}

function safeJsonParse(str, fallback) {
  try { return typeof str === 'string' ? JSON.parse(str) : str || fallback; } catch { return fallback; }
}
