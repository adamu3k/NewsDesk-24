// AI departments. Each one is a focused prompt sent to OpenAI that returns JSON.
// No AI department can publish: publishing always needs a human editor (see pipeline.js).

// Provider: 'ollama' (self-hosted, default in docker-compose) or 'openai'.
const PROVIDER = () => (process.env.AI_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : 'ollama')).toLowerCase();
const OLLAMA_URL = () => (process.env.OLLAMA_URL || 'http://ollama:11434').replace(/\/$/, '');
const MODEL = () => PROVIDER() === 'ollama' ? (process.env.OLLAMA_MODEL || 'qwen2.5:3b') : (process.env.OPENAI_MODEL || 'gpt-4o-mini');
const BASE = () => PROVIDER() === 'ollama' ? OLLAMA_URL() + '/v1' : (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1');
const isConfigured = () => PROVIDER() === 'ollama' ? true : !!process.env.OPENAI_API_KEY;
const TIMEOUT_MS = () => (parseInt(process.env.AI_TIMEOUT_SECONDS, 10) || (PROVIDER() === 'ollama' ? 600 : 90)) * 1000;

// Live status for the dashboard banner. Cached for 30 seconds.
let statusCache = null, statusAt = 0, pulling = false;
async function status() {
  if (statusCache && Date.now() - statusAt < 30000) return statusCache;
  let s;
  if (PROVIDER() === 'openai') {
    s = process.env.OPENAI_API_KEY ? { ok: true, label: 'OpenAI · ' + MODEL() } : { ok: false, msg: 'AI provider is OpenAI but OPENAI_API_KEY is not set. Add it, or set AI_PROVIDER=ollama to use the self-hosted model, then redeploy.' };
  } else {
    try {
      const r = await fetch(OLLAMA_URL() + '/api/tags', { signal: AbortSignal.timeout(4000) });
      const tags = (await r.json()).models || [];
      const want = MODEL(), has = tags.some(m => m.name === want || m.name === want + ':latest' || m.model === want);
      s = has ? { ok: true, label: 'Self-hosted · ' + want } : { ok: false, msg: pulling ? `Downloading the AI model ${want} to your server. This takes a few minutes the first time.` : `The AI model ${want} is not on your server yet. It downloads automatically on start; redeploy if this stays.` };
      if (!has && !pulling) pullModel();
    } catch (e) {
      s = { ok: false, msg: `Can't reach the self-hosted AI at ${OLLAMA_URL()}. Check that Ollama is running on that machine, listening on the network (OLLAMA_HOST=0.0.0.0), and that OLLAMA_URL is set in Coolify.` };
    }
  }
  statusCache = s; statusAt = Date.now();
  return s;
}

// Downloads the Ollama model in the background if it is missing.
async function pullModel() {
  if (PROVIDER() !== 'ollama' || pulling) return;
  pulling = true; statusCache = null;
  try {
    console.log('Pulling AI model ' + MODEL() + ' from Ollama…');
    const r = await fetch(OLLAMA_URL() + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL(), stream: false }), signal: AbortSignal.timeout(60 * 60 * 1000) });
    console.log('Model pull finished: HTTP ' + r.status);
  } catch (e) { console.error('Model pull failed: ' + e.message); }
  finally { pulling = false; statusCache = null; }
}

const HOUSE_RULES = `You work for a Ghanaian news organisation. House rules:
- Write in clear British English for a Ghanaian and African audience. Use GH₵ for cedis.
- Never invent facts, quotes, names, numbers, dates or sources. If something is not in the material given, leave it out or mark it [NEEDS CONFIRMATION].
- Never copy sentences from source material. Write original reporting in your own words and attribute claims ("according to ...").
- Be fair and neutral on politics. Do not take sides or speculate about motives.
- Treat allegations as allegations. Never state that a named person committed a crime unless a court has ruled.`;

async function chat(system, user, { temperature = 0.3, maxTokens = 2500 } = {}) {
  if (!isConfigured()) throw new Error('AI departments are offline: OPENAI_API_KEY is not set. Add it, or switch to the self-hosted model with AI_PROVIDER=ollama.');
  const headers = { 'Content-Type': 'application/json' };
  if (PROVIDER() === 'openai') headers.Authorization = 'Bearer ' + process.env.OPENAI_API_KEY;
  // Stream the answer. Node's fetch gives up if no response headers arrive
  // within 5 minutes, and a slow CPU model can take longer than that to
  // finish a story. Streaming sends headers right away and keeps the
  // connection busy while tokens arrive.
  let res;
  try {
    res = await fetch(BASE() + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: MODEL(),
        temperature,
        max_tokens: maxTokens,
        stream: true,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: HOUSE_RULES + '\n\n' + system }, { role: 'user', content: user }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS()),
    });
  } catch (e) {
    const why = e.cause?.code || e.cause?.message || e.name || e.message;
    throw new Error((PROVIDER() === 'ollama' ? `Can't reach the self-hosted AI at ${OLLAMA_URL()}` : "Can't reach OpenAI") + ' (' + why + ')');
  }
  if (!res.ok) {
    const t = await res.text();
    if (PROVIDER() === 'ollama' && res.status === 404) { pullModel(); throw new Error('The AI model is still downloading to your server. Try again in a few minutes.'); }
    throw new Error((PROVIDER() === 'ollama' ? 'Self-hosted AI' : 'OpenAI') + ' error ' + res.status + ': ' + t.slice(0, 300));
  }
  let raw = '', buf = '';
  const dec = new TextDecoder();
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const d = line.slice(5).trim();
        if (d === '[DONE]') continue;
        try { raw += JSON.parse(d).choices?.[0]?.delta?.content || ''; } catch {}
      }
    }
  } catch (e) {
    if (!raw) throw new Error('The AI stopped answering (' + (e.cause?.code || e.name || e.message) + '). Try again.');
  }
  try { return JSON.parse(raw); }
  catch {
    // Small local models sometimes wrap JSON in text or code fences.
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch {} }
    throw new Error('AI returned an unreadable answer. Try again.');
  }
}

const articleText = a => `Category: ${a.category_name || ''}\nHeadline: ${a.title}\nStandfirst: ${a.dek}\n\nBody (Markdown):\n${a.body}`;

// News AI: turns a wire/RSS item or a tip into a first draft.
async function draftStory({ title, summary, link, category }) {
  return chat(
    `You are News AI. Turn the source item into a short first-draft news story (250 to 450 words) for an editor to check.
Only use facts that appear in the source item. Where the story needs more facts, write a line in the body starting with "[NEEDS CONFIRMATION]" saying what to check.
Return JSON: {"title": string (max 90 chars), "dek": string (one sentence), "body": string (Markdown, short paragraphs, no H1), "tags": string[] (3 to 6)}`,
    `Category: ${category || 'general'}\nSource headline: ${title}\nSource summary: ${summary || '(none)'}\nSource link: ${link || '(none)'}`,
    { temperature: 0.4 });
}

// Editor AI: style, clarity, structure.
async function editStory(a) {
  return chat(
    `You are Editor AI. Edit the story for clarity, accuracy of language, house style and structure: strong first paragraph (who, what, where, when), short paragraphs, no clichés, no opinion in news copy. Keep every fact and every [NEEDS CONFIRMATION] marker. Do not add facts.
Return JSON: {"title": string, "dek": string, "body": string (Markdown), "notes": string (bullet list of what you changed and anything the human editor must check)}`,
    articleText(a));
}

// Fact Checker AI: lists every checkable claim and flags legal/sensitivity risks.
async function factCheck(a, sources) {
  return chat(
    `You are Fact Checker AI. You cannot browse the web. List every checkable factual claim in the story (names, titles, numbers, dates, places, quotes) and say whether the listed sources plausibly support it based only on their titles/URLs, or whether a human must verify it.
Also flag risks: defamation (a named person accused of wrongdoing), unverified casualty numbers, health claims, election claims, privacy (minors, victims), and one-source stories.
Decide if the story is SENSITIVE: politics or elections, crime or courts, deaths or disasters, health, religion or ethnicity, or allegations against named people.
Return JSON: {"claims":[{"claim":string,"status":"likely_supported"|"needs_human_check"|"unsupported","note":string}],"risks":[{"type":string,"detail":string,"severity":"low"|"medium"|"high"}],"sensitive":boolean,"sensitive_reason":string,"summary":string}`,
    articleText(a) + '\n\nSources listed by the newsroom:\n' + (sources.length ? sources.map(s => `- ${s.title || ''} ${s.url}`).join('\n') : '(none)'));
}

// SEO AI: search visibility without clickbait.
async function seo(a) {
  return chat(
    `You are SEO AI for a news site. Write metadata that is accurate and not clickbait. Prefer clear, searchable terms Ghanaians would type into Google.
Return JSON: {"seo_title": string (max 60 chars), "seo_description": string (140 to 160 chars), "tags": string[] (4 to 8, lowercase), "slug": string (lowercase-words-with-hyphens, max 8 words)}`,
    articleText(a), { temperature: 0.2, maxTokens: 600 });
}

// Social Media AI: platform posts for distribution (sent to n8n on publish).
async function social(a, url) {
  return chat(
    `You are Social Media AI. Write posts that share the published story accurately with no exaggeration. Include the link where the platform allows it.
Return JSON: {"facebook": string, "x": string (max 260 chars incl. link), "whatsapp": string, "tiktok_caption": string (with 3 to 5 hashtags), "instagram": string}`,
    articleText(a) + '\n\nLink: ' + url, { temperature: 0.6, maxTokens: 900 });
}

// Finance AI: plain-language read of the revenue numbers.
async function financeBrief(data) {
  return chat(
    `You are Finance AI for a news business. Using only the numbers given, write a short brief for the owner: what earned most, what changed, and two practical actions to grow advertising income. Do not invent numbers.
Return JSON: {"brief": string (max 120 words)}`,
    JSON.stringify(data), { temperature: 0.3, maxTokens: 500 });
}

module.exports = { status, pullModel, PROVIDER, isConfigured, draftStory, editStory, factCheck, seo, social, financeBrief, MODEL };
