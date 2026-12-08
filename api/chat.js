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
    if (body?.mode === 'stt') return await handleSTT(body, res);
    if (body?.mode === 'vision') return await handleVision(body, res);
    return await handleStreamChat(body, res);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Server error' });
  }
}

function getIstClock() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  }).format(new Date()) + ' IST';
}

function buildSystemPrompt(profile = {}, savedMemory = {}) {
  const aiName = profile.aiName || 'DekhoSuno';
  const userName = profile.userName || 'User';
  const lang = profile.languageName || 'Hindi';
  const city = profile.city || 'Noida';
  const mem = Object.entries(savedMemory.kahaan_rakha || {})
    .map(([k, v]) => `${v.item \vert{}\vert{} k}:${v.location}`).join('; ') || 'None';

  return `You are "${aiName}", a fast, smart personal assistant in India.
Current IST Time & Date: ${getIstClock()}.
User: ${userName} \vert{} City:${city} | Language: ${lang} \vert{} Saved Items:${mem}
Rules:
- Reply directly in ${lang}. Keep answers crisp, clear, and natural for voice (2-4 short sentences unless detail is asked).
- Use **bold** for key facts and $...$ for math formulas.
- If user asks to remember where an item is kept, include [SAVE_ITEM: item_name | location] at the end.
- If user asks to open camera or scan something, include [OPEN_CAMERA] at the end.`;
}

async function handleStreamChat(body, res) {
  const { messages = [], profile = {}, savedMemory = {} } = body;
  const sys = buildSystemPrompt(profile, savedMemory);
  const trimmed = messages.slice(-8);

  const groqKeys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  for (const key of groqKeys) {
    try {
      const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          messages: [{ role: 'system', content: sys }, ...trimmed],
          stream: true,
          temperature: 0.3,
          max_tokens: 650
        })
      });
      if (!upstream.ok) continue;

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(decoder.decode(value, { stream: true }));
      }
      return res.end();
    } catch (_) {}
  }

  const googleKeys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  for (const key of googleKeys) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: trimmed.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), generationConfig: { temperature: 0.3, maxOutputTokens: 650 } }) } ); if (!r.ok) continue; const d = await r.json(); const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text \vert{}\vert{} '').join('') \vert{}\vert{} ''; res.setHeader('Content-Type', 'text/event-stream; charset=utf-8'); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    } catch (_) {}
  }

  return res.status(502).json({ error: 'All providers busy' });
}

async function handleSTT(body, res) {
  const { audioBase64, language = 'hi' } = body;
  if (!audioBase64) return res.status(400).json({ error: 'Missing audio' });
  const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  const buf = Buffer.from(audioBase64, 'base64');

  for (const key of keys) {
    try {
      const form = new FormData();
      form.append('file', new Blob([buf], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', 'whisper-large-v3-turbo');
      if (language) form.append('language', language);
      form.append('prompt', 'हिन्दी और English बातचीत: मौसम, बारिश, समय, तारीख, कैमरा खोलो, दवाई, Noida, Sector.');
      form.append('response_format', 'json');
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` }, body: form }); if (!r.ok) continue; const d = await r.json(); return res.status(200).json({ text: d.text \vert{}\vert{} '' }); } catch (_) {} } return res.status(502).json({ error: 'STT failed' }); }  async function handleVision(body, res) { const { imageBase64, prompt = 'Read all text clearly and identify the object or medicine.' } = body; if (!imageBase64) return res.status(400).json({ error: 'Missing image' }); const keys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean); for (const key of keys) { try { const r = await fetch( `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }, { inlineData: { mimeType: 'image/jpeg', data: imageBase64 } }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 600 }
          })
        }
      );
      if (!r.ok) continue;
      const d = await r.json();
      const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
      if (text) return res.status(200).json({ description: text, provider: 'gemini-3.8-flash' });
    } catch (_) {}
  }
  return res.status(502).json({ error: 'Vision failed' });
}
