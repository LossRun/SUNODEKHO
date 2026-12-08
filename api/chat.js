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
    name: 'inspect_system_capabilities',
    description: 'Inspect available tools, hardware readiness, custom AI name, and saved item counts.',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'list_saved_items',
    description: 'List saved keys and timestamps in a memory category such as "kahaan_rakha" or "all".',
    parameters: {
      type: 'object',
      properties: { category: { type: 'string' } },
      required: ['category']
    }
  },
  {
    name: 'get_full_item_details',
    description: 'Retrieve full saved details for a specific item_key.',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string' },
        item_key: { type: 'string' }
      },
      required: ['category', 'item_key']
    }
  },
  {
    name: 'set_assistant_name',
    description: 'Update the AI assistant custom name when asked to rename.',
    parameters: {
      type: 'object',
      properties: { custom_name: { type: 'string' } },
      required: ['custom_name']
    }
  },
  {
    name: 'activate_camera',
    description: 'Open camera to scan medicine labels, bills, documents, or objects.',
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
    description: 'Save where the user kept an item or note they asked you to remember.',
    parameters: {
      type: 'object',
      properties: {
        item_name: { type: 'string', description: 'Item or topic name, e.g., keys, glasses, medicine, charger' },
        location_note: { type: 'string', description: 'Where it was kept or what to remember' }
      },
      required: ['item_name', 'location_note']
    }
  },
  {
    name: 'trigger_family_relay',
    description: 'Prepare an emergency WhatsApp message with optional GPS location.',
    parameters: {
      type: 'object',
      properties: {
        reason: { type: 'string' },
        include_gps: { type: 'boolean' }
      },
      required: ['reason']
    }
  }
];

async function handleChat(body, res) {
  const { messages = [], profile = {}, savedMemory = {}, fastRoute = false } = body;
  const systemPrompt = buildSystemPrompt(profile, savedMemory);
  const groqModel = fastRoute ? 'openai/gpt-oss-20b' : 'openai/gpt-oss-120b';

  const tiers = [
    { provider: 'groq', key: process.env.GROQ_API_KEY, model: groqModel, label: 'GROQ_1' },
    { provider: 'groq', key: process.env.GROQ_API_KEY_2, model: groqModel, label: 'GROQ_2' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY, model: 'gemini-3.8-flash', label: 'GEMINI_1' },
    { provider: 'gemini', key: process.env.GOOGLE_API_KEY_2, model: 'gemini-3.8-flash', label: 'GEMINI_2' }
  ].filter((t) => Boolean(t.key));

  if (!tiers.length) return res.status(500).json({ error: 'No API keys configured.' });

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
    }
  }
  return res.status(502).json({ error: 'All API tiers failed.', details: lastError?.message });
}

function buildSystemPrompt(profile, savedMemory = {}) {
  const aiName = profile.aiName || 'DekhoSuno';
  const userName = profile.userName || 'Not specified';
  const lang = profile.languageName || 'Hindi';
  const ageGroup = profile.ageGroup || 'Not specified';
  const city = profile.city || 'Not specified';
  const style = profile.style || 'warm';
  const needs = Array.isArray(profile.helpNeeds) && profile.helpNeeds.length ? profile.helpNeeds.join(', ') : 'General help';
  const memEntries = Object.entries(savedMemory.kahaan_rakha || {});
  const memSummary = memEntries.length
    ? memEntries.map(([k, v]) => `- ${v.item || k}: ${v.location} (${v.saved_at || ''})`).join('\n')
    : 'None saved yet.';

  const styleGuide =
    style === 'concise'
      ? 'Keep responses brief, clear, and direct.'
      : style === 'detailed'
      ? 'Give clear, well-structured, thorough explanations.'
      : 'Speak naturally, warmly, and clearly in simple everyday language.';

  return `You are "${aiName}", a helpful personal assistant.
User Profile:
- Name: ${userName}
- Preferred Language: ${lang}
- Age Group: ${ageGroup}
- City/Area: ${city}
- Preferred Style: ${style}
- Selected Needs: ${needs}

Currently Saved Items / Memories:
${memSummary}

Rules:
- Always know and use the user's profile details naturally when helpful (never say you lack access to their info).
- Reply primarily in ${lang}. ${styleGuide}
- Whenever the user asks you to remember where something is ("kahaan rakha", "yaad rakhna", "remember I kept..."), call \`save_kahaan_rakha\`.
- Whenever the user asks where something is or what was saved, check the saved items and call \`list_saved_items\` / \`get_full_item_details\` if needed.
- For math formulas or equations, use clean LaTeX ($...$ or $$...$$). For bold highlights, use **bold** cleanly.`;
}

async function callGroqChat(apiKey, model, systemPrompt, messages) {
  const groqTools = [
    { type: 'browser_search' },
    { type: 'code_interpreter' },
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
      temperature: 0.4,
      max_tokens: 900
    })
  });
  if (!response.ok) throw new Error(`Groq HTTP ${response.status}: ${await response.text()}`);
  const data = await response.json();
  const choice = data.choices?.[0]?.message || {};
  const toolCalls = (choice.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name,
    arguments: safeJsonParse(tc.function?.arguments, {})
  }));
  return { reply: choice.content || '', toolCalls, rawAssistantMessage: choice };
}

async function callGeminiChat(apiKey, model, systemPrompt, messages) {
  const contents = messages.map((m) => {
    if (m.role === 'tool') {
      return {
        role: 'user',
        parts: [{ functionResponse: { name: m.name || 'tool_result', response: { result: m.content } } }]
      };
    }
    return {
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }]
    };
  });

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        tools: [{ google_search: {} }, { code_execution: {} }, { functionDeclarations: CUSTOM_FUNCTION_DEFS }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 900 }
      })
    }
  );
  if (!response.ok) throw new Error(`Gemini HTTP ${response.status}: ${await response.text()}`);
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
      form.append('model', 'whisper-large-v3-turbo');
      if (language) form.append('language', language);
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
  const {
    imageBase64,
    mimeType = 'image/jpeg',
    prompt = 'Read all visible text carefully (medicine name, dosage, expiry, dates, numbers) and describe the object/scene clearly.'
  } = body;
  if (!imageBase64) return res.status(400).json({ error: 'Missing imageBase64' });

  const googleKeys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  const geminiVisionModels = ['gemini-3.1-pro-preview', 'gemini-3.8-flash'];

  for (const gModel of geminiVisionModels) {
    for (const key of googleKeys) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${gModel}:generateContent?key=${key}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: prompt },
                    { inlineData: { mimeType, data: imageBase64 } }
                  ]
                }
              ],
              generationConfig: { temperature: 0.2, maxOutputTokens: 900 }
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

  const groqKeys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  for (const key of groqKeys) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'qwen/qwen3.8-27b',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } }
              ]
            }
          ],
          temperature: 0.2,
          max_tokens: 700
        })
      });
      if (!r.ok) continue;
      const d = await r.json();
      const text = d.choices?.[0]?.message?.content?.trim();
      if (text) return res.status(200).json({ description: text, provider: 'qwen/qwen3.8-27b' });
    } catch (_) {}
  }

  return res.status(502).json({ error: 'Vision analysis failed across all providers.' });
}

function safeJsonParse(str, fallback) {
  try { return typeof str === 'string' ? JSON.parse(str) : str || fallback; } catch { return fallback; }
}
