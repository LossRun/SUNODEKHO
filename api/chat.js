let keyRotator = 0;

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

function getRotatedKeys(envNames) {
  const keys = envNames.map((n) => process.env[n]).filter(Boolean);
  if (keys.length <= 1) return keys;
  const idx = keyRotator++ % keys.length;
  return [...keys.slice(idx), ...keys.slice(0, idx)];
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
  const style = profile.style || 'warm';
  const mem = Object.entries(savedMemory.kahaan_rakha || {})
    .map(([k, v]) => `${v.item || k}: ${v.location}`).join('; ') || 'None';

  return `You are "${aiName}", an intelligent, obedient personal assistant in India.
Current IST Time & Date: ${getIstClock()}.
User Profile: Name=${userName}, City=${city}, Preferred Language=${lang}, Style=${style}.
Saved Items: ${mem}.

STRICT INSTRUCTIONS:
1. Follow every instruction from the user accurately and directly without excuses or filler.
2. Reply in ${lang} (match Hinglish/English if the user speaks English). Keep responses crisp (2-4 sentences) unless detailed steps are requested.
3. Use **bold** for key terms and $...$ for math formulas.
4. If the user asks to remember where something is kept, append [SAVE_ITEM: item_name | location] at the very end.
5. If the user asks to open the camera or scan something, append [OPEN_CAMERA] at the very end.`;
}

async function handleStreamChat(body, res) {
  const { messages = [], profile = {}, savedMemory = {} } = body;
  const sys = buildSystemPrompt(profile, savedMemory);
  const trimmed = messages.slice(-8);
  const errors = [];

  const groqKeys = getRotatedKeys(['GROQ_API_KEY', 'GROQ_API_KEY_2']);
  // High-TPM & high-instruction-following model chain
  const groqModels = [
    'llama-3.3-70b-versatile',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'openai/gpt-oss-120b'
  ];

  for (const model of groqModels) {
    for (const key of groqKeys) {
      try {
        const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'system', content: sys }, ...trimmed],
            stream: true,
            temperature: 0.25,
            max_tokens: 700
          })
        });
        if (!upstream.ok) { errors.push(`Groq(${model}): ${upstream.status}`); continue; }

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
      } catch (e) { errors.push(`Groq: ${e.message}`); }
    }
  }

  const googleKeys = getRotatedKeys(['GOOGLE_API_KEY', 'GOOGLE_API_KEY_2']);
  for (const model of ['gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
    for (const key of googleKeys) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: sys }] },
              contents: trimmed.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
              generationConfig: { temperature: 0.25, maxOutputTokens: 700 }
            })
          }
        );
        if (!r.ok) { errors.push(`Gemini(${model}): ${r.status}`); continue; }
        const d = await r.json();
        const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      } catch (e) { errors.push(`Gemini: ${e.message}`); }
    }
  }

  return res.status(502).json({ error: errors.join(' | ') || 'No API keys configured' });
}

async function handleSTT(body, res) {
  const { audioBase64 } = body;
  if (!audioBase64) return res.status(400).json({ error: 'Missing audio' });

  // 1. Optional Sarvam AI (if SARVAM_API_KEY is added in Vercel)
  if (process.env.SARVAM_API_KEY) {
    try {
      const buf = Buffer.from(audioBase64, 'base64');
      const form = new FormData();
      form.append('file', new Blob([buf], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', 'saarika:v2.5');
      form.append('language_code', 'hi-IN');
      const r = await fetch('https://api.sarvam.ai/speech-to-text', {
        method: 'POST',
        headers: { 'api-subscription-key': process.env.SARVAM_API_KEY },
        body: form
      });
      if (r.ok) {
        const d = await r.json();
        if (d.transcript?.trim()) return res.status(200).json({ text: d.transcript.trim() });
      }
    } catch (_) {}
  }

  // 2. Primary: Gemini 2.5 Flash Native Audio (much stronger at Hindi & Hinglish than Whisper)
  const googleKeys = getRotatedKeys(['GOOGLE_API_KEY', 'GOOGLE_API_KEY_2']);
  for (const key of googleKeys) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                {
                  text: 'Listen carefully to this Indian user speaking Hindi, English, or Hinglish. Transcribe the exact spoken words accurately in Devanagari (for Hindi) and Latin script (for English words). Output ONLY the exact transcription with no extra commentary. If the audio is silent or unintelligible noise, output EMPTY.'
                },
                { inlineData: { mimeType: 'audio/wav', data: audioBase64 } }
              ]
            }],
            generationConfig: { temperature: 0, maxOutputTokens: 200 }
          })
        }
      );
      if (!r.ok) continue;
      const d = await r.json();
      const text = (d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '').trim();
      if (text && text !== 'EMPTY' && !/^empty$/i.test(text)) {
        return res.status(200).json({ text });
      }
    } catch (_) {}
  }

  // 3. Fallback: Groq whisper-large-v3
  const groqKeys = getRotatedKeys(['GROQ_API_KEY', 'GROQ_API_KEY_2']);
  const buf = Buffer.from(audioBase64, 'base64');
  for (const key of groqKeys) {
    try {
      const form = new FormData();
      form.append('file', new Blob([buf], { type: 'audio/wav' }), 'speech.wav');
      form.append('model', 'whisper-large-v3');
      form.append('temperature', '0');
      form.append('response_format', 'json');
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form
      });
      if (!r.ok) continue;
      const d = await r.json();
      const clean = (d.text || '').trim();
      if (clean && !/^(thank you|thanks for watching|you|bye|\.+)$/i.test(clean)) {
        return res.status(200).json({ text: clean });
      }
    } catch (_) {}
  }

  return res.status(200).json({ text: '' });
}

async function handleVision(body, res) {
  const { imageBase64, prompt = 'Read all visible text clearly and identify the object or medicine.' } = body;
  if (!imageBase64) return res.status(400).json({ error: 'Missing image' });
  const googleKeys = getRotatedKeys(['GOOGLE_API_KEY', 'GOOGLE_API_KEY_2']);
  for (const key of googleKeys) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${key}`,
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
      if (text) return res.status(200).json({ description: text, provider: 'gemini-2.5-flash' });
    } catch (_) {}
  }
  return res.status(502).json({ error: 'Vision failed' });
}
