import { query } from './db.js';

export type LangCode = 'TR' | 'EN' | 'RU' | 'AR';
const ALL_LANGS: LangCode[] = ['TR', 'EN', 'RU', 'AR'];

export interface TranslateSourceFields {
  title?: string;
  badge_feature?: string;
  hero_card_subtitle?: string;
  summary?: string;
  specs?: Array<{ label: string; value: string }>;
  dossier?: Array<{ title: string; subtitle: string; status: string }>;
}

export type TranslatedByLang = Partial<Record<LangCode, TranslateSourceFields>>;

export interface AiConfigInfo {
  hasKey: boolean;
  provider: 'gemini' | 'openai' | 'groq' | 'openrouter' | 'none';
  maskedKey: string;
  rawKey: string;
}

function detectProvider(key: string): 'gemini' | 'openai' | 'groq' | 'openrouter' | 'none' {
  const k = key.trim();
  if (!k) return 'none';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-')) return 'openai';
  return 'gemini';
}

function maskKey(key: string): string {
  const k = key.trim();
  if (!k) return '';
  if (k.length <= 10) return '********';
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}

export async function getAiConfig(): Promise<AiConfigInfo> {
  const res = await query<{ value: any }>('SELECT value FROM site_settings WHERE key = $1', ['ai_config']);
  const dbKey = String(res.rows[0]?.value?.api_key || '').trim();
  const envKey = String(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  const rawKey = dbKey || envKey;
  return {
    hasKey: Boolean(rawKey),
    provider: detectProvider(rawKey),
    maskedKey: maskKey(rawKey),
    rawKey,
  };
}

export async function saveAiApiKey(apiKey: string): Promise<AiConfigInfo> {
  const clean = String(apiKey || '').trim();
  await query(
    `INSERT INTO site_settings (key, value, updated_at)
     VALUES ('ai_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify({ api_key: clean })]
  );
  return getAiConfig();
}

function buildSystemPrompt(sourceLang: LangCode, targetLangs: LangCode[]): string {
  return [
    `You are an elite multilingual real-estate copywriter for LOOK VILLA, a luxury detached villa brokerage in Tepekent, Büyükçekmece, Istanbul.`,
    `Translate the provided villa listing JSON from ${sourceLang} into these target languages: ${targetLangs.join(', ')}.`,
    `Rules:`,
    `1. Return ONLY valid JSON whose top-level keys are exactly: ${targetLangs.map((l) => `"${l}"`).join(', ')}.`,
    `2. Each language object MUST mirror the exact structure and array lengths of the input JSON (title, badge_feature, hero_card_subtitle, summary, specs, dossier).`,
    `3. If an input string is empty "", keep it "" in all target languages.`,
    `4. Keep proper place/legal terms accurate: "Tepekent", "Büyükçekmece", "Istanbul", "SPK", "Tapu", "İskan".`,
    `5. Preserve numbers, measurements (m² / м²), room layouts (e.g. "8+2", "6+1"), prices, and middle-dot separators ("·") faithfully.`,
    `6. Use refined, architectural, high-trust real-estate terminology (never exaggerated hype; if citizenship is mentioned, frame strictly as factual eligibility, never a guarantee).`,
  ].join('\n');
}

async function callGemini(apiKey: string, systemPrompt: string, userJson: string): Promise<any> {
  const isVertexKey = apiKey.trim().startsWith('AQ.');
  const urls = isVertexKey
    ? [
        `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      ]
    : [
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      ];
  let lastErr = 'Gemini API yanit vermedi.';

  for (const url of urls) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userJson }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      lastErr = data?.error?.message || `Gemini HTTP ${res.status}`;
      if (res.status === 404 || res.status === 429 || (isVertexKey && res.status === 403)) continue;
      throw new Error(lastErr);
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) throw new Error('Gemini bos yanit dondu.');
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned);
  }

  throw new Error(lastErr);
}

async function callOpenAICompatible(
  endpoint: string,
  model: string,
  apiKey: string,
  systemPrompt: string,
  userJson: string
): Promise<any> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userJson },
      ],
    }),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `API HTTP ${res.status}`);
  }
  const rawText = data?.choices?.[0]?.message?.content || '';
  if (!rawText) throw new Error('API bos yanit dondu.');
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(cleaned);
}

export async function translateVillaContent(
  sourceLangRaw: string,
  fields: TranslateSourceFields
): Promise<TranslatedByLang> {
  const cfg = await getAiConfig();
  if (!cfg.hasKey) {
    throw new Error('Otomatik ceviri icin once Gemini (AIza...) veya OpenAI (sk-...) API anahtari girin.');
  }

  const sourceLang: LangCode = ALL_LANGS.includes(sourceLangRaw as LangCode) ? (sourceLangRaw as LangCode) : 'TR';
  const targetLangs = ALL_LANGS.filter((l) => l !== sourceLang);

  const payload: TranslateSourceFields = {
    title: String(fields.title || ''),
    badge_feature: String(fields.badge_feature || ''),
    hero_card_subtitle: String(fields.hero_card_subtitle || ''),
    summary: String(fields.summary || ''),
    specs: Array.isArray(fields.specs)
      ? fields.specs.map((s) => ({ label: String(s?.label || ''), value: String(s?.value || '') }))
      : [],
    dossier: Array.isArray(fields.dossier)
      ? fields.dossier.map((d) => ({
          title: String(d?.title || ''),
          subtitle: String(d?.subtitle || ''),
          status: String(d?.status || ''),
        }))
      : [],
  };

  const hasAnyContent =
    payload.title ||
    payload.badge_feature ||
    payload.hero_card_subtitle ||
    payload.summary ||
    payload.specs?.some((s) => s.label || s.value) ||
    payload.dossier?.some((d) => d.title || d.subtitle || d.status);

  if (!hasAnyContent) {
    return {};
  }

  const systemPrompt = buildSystemPrompt(sourceLang, targetLangs);
  const userJson = JSON.stringify(payload);

  let parsed: any;
  if (cfg.provider === 'groq') {
    parsed = await callOpenAICompatible(
      'https://api.groq.com/openai/v1/chat/completions',
      'llama-3.3-70b-versatile',
      cfg.rawKey,
      systemPrompt,
      userJson
    );
  } else if (cfg.provider === 'openrouter') {
    parsed = await callOpenAICompatible(
      'https://openrouter.ai/api/v1/chat/completions',
      'google/gemini-2.0-flash-001',
      cfg.rawKey,
      systemPrompt,
      userJson
    );
  } else if (cfg.provider === 'openai') {
    parsed = await callOpenAICompatible(
      'https://api.openai.com/v1/chat/completions',
      'gpt-4o-mini',
      cfg.rawKey,
      systemPrompt,
      userJson
    );
  } else {
    parsed = await callGemini(cfg.rawKey, systemPrompt, userJson);
  }

  const out: TranslatedByLang = {};
  for (const lang of targetLangs) {
    if (parsed && typeof parsed[lang] === 'object') {
      out[lang] = parsed[lang];
    }
  }
  return out;
}
