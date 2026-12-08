let keyCursor = 0;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    return res.status(200).end();
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const rawKeys = [process.env.GOOGLE_API_KEY, process.env.GOOGLE_API_KEY_2].filter(Boolean);
  if (!rawKeys.length) {
    return res.status(500).json({ error: 'No GOOGLE_API_KEY configured.' });
  }

  // Round-robin start index so both keys share load evenly
  const start = keyCursor % rawKeys.length;
  keyCursor += 1;
  const orderedKeys = [...rawKeys.slice(start), ...rawKeys.slice(0, start)];

  const expireTime = new Date(Date.now() + 2 * 60 * 1000).toISOString();
  const newSessionExpireTime = new Date(Date.now() + 60 * 1000).toISOString();

  let lastErr = '';
  for (let i = 0; i < orderedKeys.length; i++) {
    const apiKey = orderedKeys[i];
    const keyLabel = apiKey === process.env.GOOGLE_API_KEY ? 'GOOGLE_1' : 'GOOGLE_2';

    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1alpha/auth_tokens?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uses: 1,
            expireTime,
            newSessionExpireTime
          })
        }
      );

      if (r.ok) {
        const data = await r.json();
        if (data?.name) {
          return res.status(200).json({
            token: data.name,
            keyLabel,
            models: ['models/gemini-4-live', 'models/gemini-3.8-live']
          });
        }
      } else {
        lastErr = `${keyLabel} HTTP ${r.status}: ${await r.text()}`;
      }
    } catch (e) {
      lastErr = `${keyLabel} ${e.message}`;
    }
  }

  return res.status(502).json({ error: 'Failed to mint ephemeral Live token', details: lastErr });
}
