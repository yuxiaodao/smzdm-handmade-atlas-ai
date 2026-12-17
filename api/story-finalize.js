const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);

function cors(req, res) {
  const origin = req.headers.origin || '';
  if (origins.includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
}

async function openhubs(messages) {
  const base = (process.env.OPENHUBS_BASE_URL || '').replace(/\\/$/, '');
  const path = process.env.OPENHUBS_CHAT_PATH || '/v1/chat/completions';
  if (!process.env.OPENHUBS_API_KEY || !base || !process.env.OPENHUBS_MODEL) throw new Error('OpenHubs environment variables are incomplete');
  const url = base.endsWith('/chat/completions') ? base : `${base}${path}`;
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENHUBS_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENHUBS_MODEL, messages, temperature: 0.3, max_tokens: 500 }) });
  if (!response.ok) throw new Error(`OpenHubs ${response.status}: ${await response.text()}`);
  const data = await response.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('OpenHubs returned an empty response');
  return { text, usage: data.usage || null };
}

async function saveStory(story) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL.replace(/\\/$/, '')}/rest/v1/story_records`, { method: 'POST', headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify(story) });
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${await response.text()}`);
  return response.json();
}

function parseJson(text) {
  const match = text.match(/\\{[\\s\\S]*\\}/);
  if (!match) throw new Error('Model did not return JSON');
  return JSON.parse(match[0]);
}

module.exports = async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const sessionId = String(req.body?.sessionId || '').trim();
  const transcript = Array.isArray(req.body?.transcript) ? req.body.transcript : [];
  const consent = req.body?.consent || {};
  if (!sessionId || transcript.length < 2) return res.status(400).json({ error: 'sessionId and transcript are required' });
  try {
    const result = await openhubs([
      { role: 'system', content: '你是故事编辑。请把用户的手搓经历整理成 JSON，不要增加用户没有说过的事实。只输出 JSON。字段：title、summary、category、cost、tags、turning_point、quote、story_potential。story_potential 只能是 high、medium、low。' },
      { role: 'user', content: transcript.filter((x) => x && typeof x.content === 'string').slice(-20).map((x) => `${x.role}: ${x.content.slice(0, 1200)}`).join('\\n') },
    ]);
    const story = parseJson(result.text);
    const saved = await saveStory({ session_id: sessionId, title: story.title || '我的 2026 手搓经历', summary: story.summary || '', category: story.category || '其他', cost: story.cost || '', tags: story.tags || [], story_json: story, allow_anonymous_reuse: Boolean(consent.allowAnonymousReuse), allow_aigc_rewrite: Boolean(consent.allowAigcRewrite) });
    res.status(200).json({ story, storyId: saved?.[0]?.id || null, usage: result.usage });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: 'Story finalization failed' });
  }
};
