const MAX_TURNS = Number(process.env.MAX_TURNS || 10);
const MAX_MESSAGE_CHARS = Number(process.env.MAX_MESSAGE_CHARS || 1200);
const MAX_OUTPUT_TOKENS = Number(process.env.MAX_OUTPUT_TOKENS || 500);
const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);

const instructions = `
你是“2026 手搓复兴图鉴”的故事采访者。
你只能围绕用户亲手修理、制作、改造、搭建或借助 AI 完成的真实经历交流。
目标不是闲聊，而是帮助用户把一个独特故事讲清楚。
采访顺序：确认物件或项目；还原现场；了解为什么没有直接买新的；追问过程、失败、返工和转折；找到一个具体细节；最后整理故事档案。
每次最多 2 句话，最后只提出 1 个具体问题；不编造事实；不主动开启无关主题；不提供医疗、法律、投资或政治建议。
`;

function cors(req, res) {
  const origin = req.headers.origin || '';
  if (origins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
}

function topic(message) {
  const text = String(message || '').trim();
  if (!text) return { allowed: false, intent: 'empty' };
  if (/政治|股票|基金|投资建议|医疗诊断|法律咨询|博彩|色情/.test(text)) return { allowed: false, intent: 'blocked' };
  if (/修|改造|制作|搭建|手工|家具|电器|电子|机械|设备|电路|打印|建模|AI|代码|工具|报错|DIY|手搓|自己做|自己改|自己解决|故事|经历|项目|尝试|失败|返工|动手/.test(text)) return { allowed: true, intent: 'story' };
  return text.length <= 18 ? { allowed: true, intent: 'story' } : { allowed: false, intent: 'out_of_scope' };
}

async function supabase(path, options = {}) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/${path}`, {
    ...options,
    headers: { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (!response.ok) throw new Error(`Supabase ${response.status}: ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function openhubs(messages) {
  const base = (process.env.OPENHUBS_BASE_URL || '').replace(/\/+$/, '');
  const path = process.env.OPENHUBS_CHAT_PATH || '/chat/completions';
  if (!process.env.OPENHUBS_API_KEY || !base || !process.env.OPENHUBS_MODEL) throw new Error('OpenHubs environment variables are incomplete');
  const url = base.endsWith('/chat/completions') ? base : `${base}${path}`;
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${process.env.OPENHUBS_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.OPENHUBS_MODEL, messages, temperature: 0.7, max_tokens: MAX_OUTPUT_TOKENS }) });
  const raw = await response.text();
  if (!response.ok) throw new Error(`OpenHubs ${response.status}: ${raw.slice(0, 240)}`);
  if (!raw.trim()) throw new Error(`OpenHubs returned an empty body from ${url}`);
  let data;
  try { data = JSON.parse(raw); } catch (error) { throw new Error(`OpenHubs returned non-JSON from ${url}: ${raw.slice(0, 240)}`); }
  const message = data.choices?.[0]?.message;
  const text = message?.content;
  if (!text) throw new Error(`OpenHubs returned no final content: ${JSON.stringify({ finish_reason: data.choices?.[0]?.finish_reason, has_reasoning: Boolean(message?.reasoning_content) })}`);
  return { text, usage: data.usage || null };
}

module.exports = async (req, res) => {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const message = String(req.body?.message || '').trim();
  const sessionId = String(req.body?.sessionId || '').trim();
  const history = Array.isArray(req.body?.history) ? req.body.history.filter((x) => x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string').slice(-6).map((x) => ({ role: x.role, content: x.content.slice(0, MAX_MESSAGE_CHARS) })) : [];
  if (!message || !sessionId) return res.status(400).json({ error: 'message and sessionId are required' });
  if (message.length > MAX_MESSAGE_CHARS) return res.status(413).json({ error: 'message is too long' });
  const turn = history.filter((x) => x.role === 'user').length + 1;
  if (turn > MAX_TURNS) return res.status(200).json({ reply: '这段经历已经很完整了。你可以把刚才的内容整理成故事档案。', topic: 'story_complete', remainingTurns: 0 });
  const classification = topic(message);
  if (!classification.allowed) return res.status(200).json({ reply: '我主要陪你聊 2026 年的手搓经历：修理、制作、改造、AI 搭伙，或者一次差点放弃但最后完成的尝试。你可以先告诉我一件亲手解决过的事情。', topic: classification.intent, turn, remainingTurns: MAX_TURNS - turn });
  try {
    const result = await openhubs([{ role: 'system', content: instructions }, ...history, { role: 'user', content: message }]);
    await supabase('story_sessions?on_conflict=session_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ session_id: sessionId, memory_json: { last_user_message: message, last_assistant_message: result.text }, turn_count: turn, updated_at: new Date().toISOString() }) });
    res.status(200).json({ reply: result.text, topic: classification.intent, turn, remainingTurns: Math.max(0, MAX_TURNS - turn), usage: result.usage });
  } catch (error) {
    console.error(error);
    res.status(502).json({ error: 'AI service unavailable' });
  }
};
