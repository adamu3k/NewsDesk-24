// AI departments. Each one is a focused prompt sent to OpenAI that returns JSON.
// No AI department can publish: publishing always needs a human editor (see pipeline.js).

const MODEL = () => process.env.OPENAI_MODEL || 'gpt-4o-mini';
const isConfigured = () => !!process.env.OPENAI_API_KEY;

const HOUSE_RULES = `You work for a Ghanaian news organisation. House rules:
- Write in clear British English for a Ghanaian and African audience. Use GH₵ for cedis.
- Never invent facts, quotes, names, numbers, dates or sources. If something is not in the material given, leave it out or mark it [NEEDS CONFIRMATION].
- Never copy sentences from source material. Write original reporting in your own words and attribute claims ("according to ...").
- Be fair and neutral on politics. Do not take sides or speculate about motives.
- Treat allegations as allegations. Never state that a named person committed a crime unless a court has ruled.`;

async function chat(system, user, { temperature = 0.3, maxTokens = 2500 } = {}) {
  if (!isConfigured()) throw new Error('OPENAI_API_KEY is not set, so AI departments are offline. Add it in your environment and restart.');
  const base = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({
      model: MODEL(),
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: HOUSE_RULES + '\n\n' + system }, { role: 'user', content: user }],
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error('OpenAI error ' + res.status + ': ' + t.slice(0, 300));
  }
  const data = await res.json();
  try { return JSON.parse(data.choices[0].message.content); }
  catch { throw new Error('AI returned an unreadable answer. Try again.'); }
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

module.exports = { isConfigured, draftStory, editStory, factCheck, seo, social, financeBrief, MODEL };
