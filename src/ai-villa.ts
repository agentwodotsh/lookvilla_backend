import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { query } from './db.js';
import { getUploadsDir, toRelativeUploadsPath } from './media.js';
import { getAiConfig, type LangCode } from './translate.js';

const ALL_LANGS: LangCode[] = ['TR', 'EN', 'RU', 'AR'];
const VALID_CATEGORIES = ['exterior', 'garden', 'living', 'kitchen', 'bedroom', 'bathroom', 'other'] as const;
type PhotoCategory = (typeof VALID_CATEGORIES)[number];
const CAT_ORDER: PhotoCategory[] = ['exterior', 'garden', 'living', 'kitchen', 'bedroom', 'bathroom', 'other'];

const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-4-hydrogen', 'gemini-flash-latest'];

export const AUTO_CORE_SPEC_RE =
  /^(brüt\s*\/\s*net|brüt kullanım|kapalı kullanım|net iç|gross\s*\/\s*net|gross interior|net interior|müstakil arsa|arsa payı|arsa alanı|private land|площадь участка|مساحة الأرض|oda\s*\/\s*banyo|oda düzeni|yatak odası|banyo sayısı|bedrooms\s*\/\s*bathrooms|room layout|спальни\s*\/\s*ванные|غرف النوم|tapu durumu|title deed|титул собственности|سند الملكية|m² birim fiyat|price per m²|konum\s*\/\s*etap|bölge\s*\/\s*etap|district\s*\/\s*zone)/i;

export function isAutoCoreSpecRow(row: any): boolean {
  if (!row || typeof row !== 'object') return true;
  const labels = Object.values(row.label || {}).map((v) => String(v || '').trim());
  const values = Object.values(row.value || {}).map((v) => String(v || '').trim());
  if (!labels.some(Boolean) || !values.some(Boolean)) return true;
  return labels.some((l) => l && AUTO_CORE_SPEC_RE.test(l));
}

export function sanitizeExtraSpecs(specs: any): any[] {
  if (!Array.isArray(specs)) return [];
  return specs.filter((r) => !isAutoCoreSpecRow(r));
}

type MultimodalPart = { text: string } | { inlineData: { mimeType: string; data: string } };

function parseJsonResponse(rawText: string): any {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI yaniti gecerli JSON formatinda degil.');
  }
}

async function callGeminiMultimodal(
  apiKey: string,
  systemPrompt: string,
  parts: MultimodalPart[],
  temperature = 0.2
): Promise<any> {
  let lastErr = 'Gemini API yanit vermedi.';

  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature,
          responseMimeType: 'application/json',
        },
      }),
    });

    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      lastErr = data?.error?.message || `Gemini HTTP ${res.status}`;
      if (res.status === 404 || res.status === 429 || res.status === 503) continue;
      throw new Error(lastErr);
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) throw new Error('Gemini bos yanit dondu.');
    return parseJsonResponse(rawText);
  }

  throw new Error(lastErr);
}

async function callOpenAiMultimodal(
  endpoint: string,
  model: string,
  apiKey: string,
  systemPrompt: string,
  parts: MultimodalPart[],
  temperature = 0.2
): Promise<any> {
  const content = parts.map((p) => {
    if ('text' in p) return { type: 'text', text: p.text };
    return {
      type: 'image_url',
      image_url: { url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}`, detail: 'low' },
    };
  });

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content },
      ],
    }),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `API HTTP ${res.status}`);
  }
  const rawText = data?.choices?.[0]?.message?.content || '';
  if (!rawText) throw new Error('API bos yanit dondu.');
  return parseJsonResponse(rawText);
}

async function runAiJson(systemPrompt: string, parts: MultimodalPart[], temperature = 0.2): Promise<any> {
  const cfg = await getAiConfig();
  if (!cfg.hasKey) {
    throw new Error('AI otomasyonu icin once Ayarlar sekmesinden Gemini API anahtari girin.');
  }
  const hasImages = parts.some((p) => 'inlineData' in p);

  if (cfg.provider === 'groq') {
    if (hasImages) {
      throw new Error('Fotograf analizi icin Gemini (AIza... / AQ....) veya OpenAI API anahtari gerekir.');
    }
    return callOpenAiMultimodal(
      'https://api.groq.com/openai/v1/chat/completions',
      'llama-3.3-70b-versatile',
      cfg.rawKey,
      systemPrompt,
      parts,
      temperature
    );
  }
  if (cfg.provider === 'openrouter') {
    return callOpenAiMultimodal(
      'https://openrouter.ai/api/v1/chat/completions',
      'google/gemini-2.0-flash-001',
      cfg.rawKey,
      systemPrompt,
      parts,
      temperature
    );
  }
  if (cfg.provider === 'openai') {
    return callOpenAiMultimodal(
      'https://api.openai.com/v1/chat/completions',
      'gpt-4o-mini',
      cfg.rawKey,
      systemPrompt,
      parts,
      temperature
    );
  }
  return callGeminiMultimodal(cfg.rawKey, systemPrompt, parts, temperature);
}

function resolveUploadDiskPath(urlPath: string): string | null {
  const rel = toRelativeUploadsPath(urlPath);
  if (!rel.startsWith('/uploads/')) return null;
  const uploadsRoot = path.resolve(getUploadsDir());
  const abs = path.resolve(uploadsRoot, rel.slice('/uploads/'.length));
  if (!abs.startsWith(uploadsRoot)) return null;
  return fs.existsSync(abs) ? abs : null;
}

function normalizeCategory(raw: any): PhotoCategory {
  const s = String(raw || '').trim().toLowerCase() as PhotoCategory;
  return (VALID_CATEGORIES as readonly string[]).includes(s) ? s : 'other';
}

interface PhotoRow {
  id: number;
  orig_name: string;
  thumb_url: string;
  full_url: string;
  width: number;
  height: number;
  category: string;
  is_cover: boolean;
  sort_order: number;
}

interface PhotoAnalysis {
  id: number;
  category: PhotoCategory;
  quality_score: number;
  is_hero_candidate: boolean;
  sub_order: number;
}

export interface ArrangePhotosResult {
  photosAnalyzed: number;
  coverPhotoId: number | null;
  visualFeatures: string[];
}

export async function arrangeVillaPhotosWithAi(villaId: number): Promise<ArrangePhotosResult> {
  const cfg = await getAiConfig();
  if (!cfg.hasKey) {
    throw new Error('Fotograf analizi icin once Ayarlar sekmesinden Gemini API anahtari girin.');
  }

  const pRes = await query<PhotoRow>(
    `SELECT id, orig_name, thumb_url, full_url, width, height, category, is_cover, sort_order
     FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC`,
    [villaId]
  );
  const photos = pRes.rows;
  if (!photos.length) {
    return { photosAnalyzed: 0, coverPhotoId: null, visualFeatures: [] };
  }

  const prepared: Array<{ row: PhotoRow; base64: string }> = [];
  for (const row of photos) {
    const filePath = resolveUploadDiskPath(row.thumb_url) || resolveUploadDiskPath(row.full_url);
    if (!filePath) continue;
    try {
      const jpegBuf = await sharp(filePath, { failOn: 'none' })
        .rotate()
        .resize({ width: 384, height: 384, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 65 })
        .toBuffer();
      prepared.push({ row, base64: jpegBuf.toString('base64') });
    } catch (err) {
      console.error('[ai-villa] Thumbnail resize warning:', row.id, err);
    }
  }

  const visionPrompt = [
    `You are an architectural curator and luxury real-estate photo editor for LOOK VILLA (Tepekent, Büyükçekmece, Istanbul).`,
    `Analyze each attached villa photograph paired with its "Photo ID" label, categorize it accurately, and score its visual quality for a luxury walkthrough gallery.`,
    ``,
    `Valid categories (you MUST output one of these exact strings):`,
    `- "exterior": villa exterior facade, architectural front/back elevation, drone/aerial shot, swimming pool with building, dusk/twilight exterior view`,
    `- "garden": landscaped lawn, garden terrace, pergola, outdoor lounge/dining, veranda, standalone pool deck`,
    `- "living": living room, salon, dining room, fireplace lounge, entrance foyer, staircase hall, winter garden interior`,
    `- "kitchen": kitchen, kitchen island, cabinetry, dining nook`,
    `- "bedroom": bedrooms, master suite, walk-in closet / dressing area`,
    `- "bathroom": bathrooms, en-suite bath, jacuzzi, Turkish hamam, sauna`,
    `- "other": garage, corridor, utility/laundry room, balcony rail view, entrance gate, floor plan, closeup detail`,
    ``,
    `Scoring & ordering instructions:`,
    `- "quality_score" (0-100): lighting, sharpness, framing, architectural appeal, minimal visual clutter.`,
    `- "is_hero_candidate" (boolean): true ONLY for standout wide exterior/architecture or pool+facade photos suitable as the primary #1 cover photo (never blurry, never bedrooms/bathrooms/tight closeups).`,
    `- "sub_order" (1-99): architectural walkthrough ordering WITHIN that category (best wide showcase first, then secondary angle, then details).`,
    `- "visual_features": concise factual array of notable architectural/luxury features clearly seen in this batch (e.g. "private swimming pool", "landscaped garden lawn", "natural stone facade", "glass terrace balustrade", "fireplace", "marble staircase", "modern kitchen island", "sauna / Turkish bath", "enclosed winter garden", "outdoor pergola lounge"). Max 10 short phrases. ONLY list features visibly present.`,
    ``,
    `Return ONLY valid JSON:`,
    `{`,
    `  "photos": [`,
    `    { "id": 123, "category": "exterior", "quality_score": 88, "is_hero_candidate": true, "sub_order": 1 }`,
    `  ],`,
    `  "visual_features": ["private swimming pool", "..."]`,
    `}`,
  ].join('\n');

  const BATCH_SIZE = 15;
  const batches: Array<Array<{ row: PhotoRow; base64: string }>> = [];
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    batches.push(prepared.slice(i, i + BATCH_SIZE));
  }

  const analysisById = new Map<number, PhotoAnalysis>();
  const featureSet = new Map<string, string>();

  const CONCURRENCY = 2;
  let cursor = 0;
  async function worker() {
    while (cursor < batches.length) {
      const idx = cursor++;
      const batch = batches[idx];
      const parts: MultimodalPart[] = [
        { text: `Analyze these ${batch.length} villa photos (batch ${idx + 1}/${batches.length}):` },
      ];
      for (const item of batch) {
        parts.push({ text: `Photo ID: ${item.row.id} (${item.row.width}x${item.row.height})` });
        parts.push({ inlineData: { mimeType: 'image/jpeg', data: item.base64 } });
      }

      const parsed = await runAiJson(visionPrompt, parts, 0.15);
      const list = Array.isArray(parsed?.photos) ? parsed.photos : [];
      for (const p of list) {
        const pid = Number(p?.id);
        if (!Number.isFinite(pid)) continue;
        analysisById.set(pid, {
          id: pid,
          category: normalizeCategory(p?.category),
          quality_score: Math.max(0, Math.min(100, Number(p?.quality_score ?? 50) || 50)),
          is_hero_candidate: Boolean(p?.is_hero_candidate),
          sub_order: Math.max(1, Math.min(999, Number(p?.sub_order ?? 50) || 50)),
        });
      }

      if (Array.isArray(parsed?.visual_features)) {
        for (const f of parsed.visual_features) {
          const clean = String(f || '').trim();
          if (!clean) continue;
          const key = clean.toLowerCase();
          if (!featureSet.has(key)) featureSet.set(key, clean);
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, batches.length)) }, () => worker()));

  const enriched = photos.map((row) => {
    const a = analysisById.get(row.id) || {
      id: row.id,
      category: normalizeCategory(row.category),
      quality_score: 50,
      is_hero_candidate: false,
      sub_order: 50,
    };
    const ratio = row.width && row.height ? row.width / row.height : 1;
    const aspectBonus = ratio >= 1.15 ? 8 : ratio >= 0.72 ? 5 : 0;
    return {
      row,
      analysis: a,
      coverScore: a.quality_score + aspectBonus,
    };
  });

  const pickBest = (list: typeof enriched) =>
    list.slice().sort((x, y) => y.coverScore - x.coverScore || x.row.id - y.row.id)[0] || null;

  const chosenCover =
    pickBest(enriched.filter((e) => e.analysis.category === 'exterior' && e.analysis.is_hero_candidate)) ||
    pickBest(enriched.filter((e) => e.analysis.category === 'exterior')) ||
    pickBest(enriched.filter((e) => e.analysis.category === 'garden')) ||
    pickBest(enriched.filter((e) => e.analysis.category === 'living')) ||
    pickBest(enriched);

  const coverPhotoId = chosenCover ? chosenCover.row.id : null;

  const ordered = enriched.slice().sort((a, b) => {
    if (a.row.id === coverPhotoId) return -1;
    if (b.row.id === coverPhotoId) return 1;
    const catDiff = CAT_ORDER.indexOf(a.analysis.category) - CAT_ORDER.indexOf(b.analysis.category);
    if (catDiff !== 0) return catDiff;
    if (a.analysis.sub_order !== b.analysis.sub_order) return a.analysis.sub_order - b.analysis.sub_order;
    if (b.analysis.quality_score !== a.analysis.quality_score) return b.analysis.quality_score - a.analysis.quality_score;
    return a.row.sort_order - b.row.sort_order || a.row.id - b.row.id;
  });

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    await query(
      `UPDATE villa_photos SET category = $1, sort_order = $2, is_cover = $3 WHERE id = $4 AND villa_id = $5`,
      [item.analysis.category, i, item.row.id === coverPhotoId, item.row.id, villaId]
    );
  }

  return {
    photosAnalyzed: prepared.length,
    coverPhotoId,
    visualFeatures: Array.from(featureSet.values()).slice(0, 15),
  };
}

export interface ExtractedCoreFields {
  price_usd: number | null;
  gross_m2: number | null;
  net_m2: number | null;
  land_m2: number | null;
  bedrooms: number | null;
  bedrooms_label: string | null;
  bathrooms: number | null;
  zone: string | null;
  has_pool: boolean | null;
  citizenship_eligible: boolean | null;
  clean_file_verified: boolean | null;
}

export interface GeneratedVillaListing {
  extracted_core: ExtractedCoreFields;
  title_i18n: Partial<Record<LangCode, string>>;
  badge_feature_i18n: Partial<Record<LangCode, string>>;
  hero_card_subtitle_i18n: Partial<Record<LangCode, string>>;
  summary_i18n: Partial<Record<LangCode, string>>;
  extra_specs: Array<{
    label: Partial<Record<LangCode, string>>;
    value: Partial<Record<LangCode, string>>;
  }>;
}

function collapseSingleParagraph(text: any): string {
  return String(text || '')
    .replace(/\s*\r?\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function toPosIntOrNull(val: any): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Math.round(Number(val));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function generateVillaListingWithAi(params: {
  roughNotes: string;
  currentVilla: any;
  visualFeatures: string[];
}): Promise<GeneratedVillaListing> {
  const { roughNotes, currentVilla, visualFeatures } = params;

  const systemPrompt = [
    `You are an elite multilingual luxury real-estate architect, data extractor, and copywriter for LOOK VILLA (LOOK GAYRİMENKUL / LOOK ESTATE) in Tepekent, Büyükçekmece, Istanbul.`,
    `Given rough Turkish/multilingual notes, existing structured villa fields, and features visually observed in the villa's uploaded photographs, produce clean structured fields and refined 4-language (TR, EN, RU, AR) listing copy.`,
    ``,
    `STRICT RULES:`,
    `1. extracted_core:`,
    `   - ONLY output non-null values for fields EXPLICITLY mentioned in roughNotes (or "has_pool": true if a swimming pool is visibly present in visualFeatures).`,
    `   - NEVER guess, invent, or hallucinate numbers (price_usd, gross_m2, net_m2, land_m2, bedrooms, bathrooms) that are not explicitly written in roughNotes. If not stated in roughNotes, set that key to null.`,
    `   - If roughNotes specifies room layout like "8+2" or "6+1", set both bedrooms_label (e.g. "8+2") and bedrooms (e.g. 8).`,
    `   - If roughNotes explicitly states USD price (e.g. "1.45M$", "$1,450,000", "1 milyon 200 bin dolar"), extract numeric price_usd; otherwise null.`,
    `   - If roughNotes explicitly states "havuz yok", set has_pool: false; if pool is mentioned or seen in visualFeatures, set true.`,
    `   - If roughNotes explicitly mentions citizenship ("vatandaşlığa uygun" -> true, "uygun değil" -> false) or Clean File/İskan/Tapu ("temiz dosya" / "iskanlı" -> true), set the boolean; otherwise null.`,
    ``,
    `2. Multilingual copy (MUST include TR, EN, RU, AR for every field):`,
    `   - title_i18n: concise, authentic, refined architectural villa title (3-7 words) grounded in real features and Tepekent (e.g. "Tepekent’te Havuzlu Müstakil Malikane" / "Private Pool Detached Villa in Tepekent"). NEVER invent cliché names or use forbidden mock names ("Sedir", "Akdeniz", "Zeytin"). If ref_code is e.g. TP-101, incorporate the real character naturally without making it look robotic.`,
    `   - badge_feature_i18n: short 2-item card feature tag joined by " · " (e.g. "Özel Havuz · Geniş Bahçe" / "Private Pool · Landscaped Garden").`,
    `   - hero_card_subtitle_i18n: short 3-5 word subtitle (e.g. "Müstakil Villa · Temiz Dosya" / "Detached Villa · Clean File").`,
    `   - summary_i18n: STRICTLY ONE SINGLE PARAGRAPH per language (ZERO line breaks / newlines, 3-4 crisp sentences, ~45-75 words). Clear, calm, factual, high-trust architectural monograph tone. NEVER invent measurements, materials, or distances not supported by the inputs. NO exclamation marks or hype. If citizenship eligibility is mentioned (only when applicable), state factually as eligibility ("vatandaşlık başvurusuna uygun"), NEVER a sales guarantee.`,
    ``,
    `3. extra_specs:`,
    `   - Array of { label: { TR, EN, RU, AR }, value: { TR, EN, RU, AR } } ONLY for notable additional architectural/technical details mentioned in roughNotes or clearly seen in visualFeatures (e.g. Kış Bahçesi, Şömine, Türk Hamamı & Sauna, Kat Dağılımı, Isıtma & Soğutma, Kapalı Otopark, Müştemilat, Peyzaj & Sulama, Güvenlik).`,
    `   - STRICTLY FORBID repeating core Section 1 fields (Brüt/Net m², Müstakil Arsa, Oda/Banyo Düzeni, Bölge/Etap, Tapu Durumu, basic Havuz status). Return [] if no additional architectural specs exist.`,
    ``,
    `Return ONLY valid JSON:`,
    `{`,
    `  "extracted_core": {`,
    `    "price_usd": null,`,
    `    "gross_m2": null,`,
    `    "net_m2": null,`,
    `    "land_m2": null,`,
    `    "bedrooms": null,`,
    `    "bedrooms_label": null,`,
    `    "bathrooms": null,`,
    `    "zone": null,`,
    `    "has_pool": null,`,
    `    "citizenship_eligible": null,`,
    `    "clean_file_verified": null`,
    `  },`,
    `  "title_i18n": { "TR": "...", "EN": "...", "RU": "...", "AR": "..." },`,
    `  "badge_feature_i18n": { "TR": "...", "EN": "...", "RU": "...", "AR": "..." },`,
    `  "hero_card_subtitle_i18n": { "TR": "...", "EN": "...", "RU": "...", "AR": "..." },`,
    `  "summary_i18n": { "TR": "...", "EN": "...", "RU": "...", "AR": "..." },`,
    `  "extra_specs": []`,
    `}`,
  ].join('\n');

  const inputPayload = {
    rough_notes: String(roughNotes || '').trim(),
    existing_villa_fields: {
      ref_code: currentVilla?.ref_code || '',
      price_usd: Number(currentVilla?.price_usd || 0),
      gross_m2: Number(currentVilla?.gross_m2 || 0),
      net_m2: Number(currentVilla?.net_m2 || 0),
      land_m2: Number(currentVilla?.land_m2 || 0),
      bedrooms: Number(currentVilla?.bedrooms || 0),
      bedrooms_label: currentVilla?.bedrooms_label || '',
      bathrooms: Number(currentVilla?.bathrooms || 0),
      zone: currentVilla?.zone || '',
      has_pool: Boolean(currentVilla?.has_pool),
      citizenship_eligible: Boolean(currentVilla?.citizenship_eligible),
      clean_file_verified: Boolean(currentVilla?.clean_file_verified),
      existing_title_tr: currentVilla?.title_i18n?.TR || '',
      existing_extra_specs: sanitizeExtraSpecs(currentVilla?.specs_json),
    },
    photo_visual_features: visualFeatures,
  };

  const parsed = await runAiJson(systemPrompt, [{ text: JSON.stringify(inputPayload) }], 0.25);
  const rawCore = parsed?.extracted_core || {};

  const extracted_core: ExtractedCoreFields = {
    price_usd: toPosIntOrNull(rawCore.price_usd),
    gross_m2: toPosIntOrNull(rawCore.gross_m2),
    net_m2: toPosIntOrNull(rawCore.net_m2),
    land_m2: toPosIntOrNull(rawCore.land_m2),
    bedrooms: toPosIntOrNull(rawCore.bedrooms),
    bedrooms_label:
      typeof rawCore.bedrooms_label === 'string' && rawCore.bedrooms_label.trim()
        ? rawCore.bedrooms_label.trim()
        : null,
    bathrooms: toPosIntOrNull(rawCore.bathrooms),
    zone: typeof rawCore.zone === 'string' && rawCore.zone.trim() ? rawCore.zone.trim() : null,
    has_pool: typeof rawCore.has_pool === 'boolean' ? rawCore.has_pool : null,
    citizenship_eligible: typeof rawCore.citizenship_eligible === 'boolean' ? rawCore.citizenship_eligible : null,
    clean_file_verified: typeof rawCore.clean_file_verified === 'boolean' ? rawCore.clean_file_verified : null,
  };

  const normalizeLangMap = (obj: any, singleParagraph = false) => {
    const out: Partial<Record<LangCode, string>> = {};
    for (const lang of ALL_LANGS) {
      const val = obj?.[lang];
      if (typeof val === 'string' && val.trim()) {
        out[lang] = singleParagraph ? collapseSingleParagraph(val) : val.trim();
      }
    }
    return out;
  };

  const rawExtra = Array.isArray(parsed?.extra_specs) ? parsed.extra_specs : [];
  const normalizedExtra = rawExtra
    .map((row: any) => ({
      label: normalizeLangMap(row?.label),
      value: normalizeLangMap(row?.value),
    }))
    .filter((row: any) => Object.keys(row.label).length > 0 && Object.keys(row.value).length > 0);

  return {
    extracted_core,
    title_i18n: normalizeLangMap(parsed?.title_i18n),
    badge_feature_i18n: normalizeLangMap(parsed?.badge_feature_i18n),
    hero_card_subtitle_i18n: normalizeLangMap(parsed?.hero_card_subtitle_i18n),
    summary_i18n: normalizeLangMap(parsed?.summary_i18n, true),
    extra_specs: sanitizeExtraSpecs(normalizedExtra),
  };
}

export async function automateVillaWithAi(
  villaId: number,
  options: { roughNotes?: string; arrangePhotos?: boolean; generateCopy?: boolean } = {}
): Promise<{
  arrangeResult: ArrangePhotosResult;
  listingResult: GeneratedVillaListing | null;
}> {
  const arrangeResult =
    options.arrangePhotos !== false
      ? await arrangeVillaPhotosWithAi(villaId)
      : { photosAnalyzed: 0, coverPhotoId: null, visualFeatures: [] };

  let listingResult: GeneratedVillaListing | null = null;
  if (options.generateCopy !== false) {
    const vRes = await query('SELECT * FROM villas WHERE id = $1', [villaId]);
    if (vRes.rows[0]) {
      listingResult = await generateVillaListingWithAi({
        roughNotes: String(options.roughNotes || ''),
        currentVilla: vRes.rows[0],
        visualFeatures: arrangeResult.visualFeatures,
      });
    }
  }

  return { arrangeResult, listingResult };
}
