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
    if (body?.mode === 'vision') return await handleVision(body, res);
    return await handleFallbackChat(body, res);
  } catch (err) {
    return res.status(500).json({ error: 'Server error', details: err.message });
  }
}

async function handleFallbackChat(body, res) {
  const { messages = [], profile = {} } = body;
  const keys = [process.env.GROQ_API_KEY, process.env.GROQ_API_KEY_2].filter(Boolean);
  if (!keys.length) return res.status(500).json({ error: 'No fallback keys configured.' });

  const nowIst = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).format(new Date()) + ' IST';

  const sys = `You are "${profile.aiName || 'DekhoSuno'}". Current IST Time: ${nowIst}. Reply concisely in ${profile.languageName || 'Hindi'}.`;

  for (const key of keys) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          messages: [{ role: 'system', content: sys }, ...messages],
          temperature: 0.25,
          max_tokens: 600
        })
      });
      if (!r.ok) continue;
      const d = await r.json();
      return res.status(200).json({ reply: d.choices?.[0]?.message?.content || '' });
    } catch (_) {}
  }
  return res.status(502).json({ error: 'Fallback chat failed' });
}

async function handleVision(body, res) {
  const { imageBase64, mimeType = 'image/jpeg', prompt = 'Read all text and identify the object clearly.' } = body;
  if (!imageBase64) return res.status(400).json({ error: 'Missing imageBase64' });

  const keys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  for (const model of ['gemini-3.1-pro-preview', 'gemini-3.8-flash']) {
    for (const key of keys) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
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
        if (text) return res.status(200).json({ description: text, provider: model });
      } catch (_) {}
    }
  }
  return res.status(502).json({ error: 'Vision failed' });
}
