import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load .env automatically when running directly with Node / PM2 (without Docker)
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}
import { initDb, query } from './db.js';
import { hashPassword, requireAdmin, signToken, verifyPassword, verifyToken } from './auth.js';
import {
  extractImagesFromZip,
  getUploadsDir,
  processImageBuffer,
  removeUploadedFile,
  saveVideoStream,
  toRelativeUploadsPath,
} from './media.js';
import { DEFAULT_SETTINGS, runSeed } from './seed.js';
import { getAiConfig, saveAiApiKey, translateVillaContent } from './translate.js';
import { arrangeVillaPhotosWithAi, generateVillaListingWithAi, sanitizeExtraSpecs } from './ai-villa.js';
import { startTcmbAutoRefresh, syncTcmbIntoSettings } from './tcmb.js';

function mergeExtraSpecs(existingSpecs: any, aiSpecs: any): any[] {
  const existing = sanitizeExtraSpecs(existingSpecs);
  const incoming = sanitizeExtraSpecs(aiSpecs);
  if (!incoming.length) return existing;
  const out = [...existing];
  for (const row of incoming) {
    const key = String(row?.label?.TR || row?.label?.EN || '').trim().toLowerCase();
    if (!key) continue;
    const matchIdx = out.findIndex(
      (r) => String(r?.label?.TR || r?.label?.EN || '').trim().toLowerCase() === key
    );
    if (matchIdx !== -1) out[matchIdx] = row;
    else out.push(row);
  }
  return out;
}

function sanitizeDossierRows(dossier: any): any[] {
  if (!Array.isArray(dossier)) return [];
  return dossier.filter((d) => {
    if (!d || typeof d !== 'object') return false;
    return Object.values(d.title || {}).some((v) => String(v || '').trim().length > 0);
  });
}

function resolveBedrooms(rawBeds: any, bedsLabel: any): number {
  const n = Number(rawBeds || 0);
  if (n > 0) return n;
  const parsed = parseInt(String(bedsLabel || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function stripStaleSeedLangs(titleObjRaw: any, sumObjRaw: any): { titleObj: any; sumObj: any; changed: boolean } {
  const titleObj = Object.assign({}, titleObjRaw || {});
  const sumObj = Object.assign({}, sumObjRaw || {});
  const trTitle = String(titleObj.TR || '').trim();
  const trSum = String(sumObj.TR || '').trim();
  let changed = false;

  if (trTitle && !/sedir/i.test(trTitle)) {
    for (const lang of ['EN', 'RU', 'AR']) {
      if (/sedir|سدير/i.test(String(titleObj[lang] || ''))) {
        delete titleObj[lang];
        changed = true;
      }
      if (/sedir|سدير/i.test(String(sumObj[lang] || '')) || (/2[.,\s]?150/.test(String(sumObj[lang] || '')) && !/2[.,\s]?150/.test(trSum))) {
        delete sumObj[lang];
        changed = true;
      }
    }
  }
  if (trTitle && !/akdeniz/i.test(trTitle)) {
    for (const lang of ['EN', 'RU', 'AR']) {
      if (/akdeniz|أكدنيز/i.test(String(titleObj[lang] || ''))) {
        delete titleObj[lang];
        changed = true;
      }
      if (/akdeniz|أكدنيز/i.test(String(sumObj[lang] || ''))) {
        delete sumObj[lang];
        changed = true;
      }
    }
  }
  return { titleObj, sumObj, changed };
}

async function cleanupStaleSeedTranslations(): Promise<void> {
  try {
    const rows = await query<{
      id: number;
      title_i18n: any;
      badge_feature_i18n: any;
      hero_card_subtitle_i18n: any;
      summary_i18n: any;
      specs_json: any;
      dossier_json: any;
    }>('SELECT id, title_i18n, badge_feature_i18n, hero_card_subtitle_i18n, summary_i18n, specs_json, dossier_json FROM villas');

    const cfg = await getAiConfig().catch(() => null);

    for (const v of rows.rows) {
      const { titleObj, sumObj, changed: i18nChanged } = stripStaleSeedLangs(v.title_i18n, v.summary_i18n);
      const cleanedSpecs = sanitizeExtraSpecs(v.specs_json);
      const specsChanged = JSON.stringify(cleanedSpecs) !== JSON.stringify(v.specs_json || []);

      if (!i18nChanged && !specsChanged) continue;

      const badgeObj = Object.assign({}, v.badge_feature_i18n || {});
      const heroSubObj = Object.assign({}, v.hero_card_subtitle_i18n || {});
      const dossierArr = sanitizeDossierRows(v.dossier_json);

      if (cfg?.hasKey && titleObj.TR && (!titleObj.EN || !sumObj.EN)) {
        try {
          const trRes = await translateVillaContent('TR', {
            title: titleObj.TR || '',
            badge_feature: badgeObj.TR || '',
            hero_card_subtitle: heroSubObj.TR || '',
            summary: sumObj.TR || '',
            specs: cleanedSpecs.map((s: any) => ({ label: s.label?.TR || '', value: s.value?.TR || '' })),
            dossier: dossierArr.map((d: any) => ({
              title: d.title?.TR || '',
              subtitle: d.subtitle?.TR || '',
              status: d.status?.TR || '',
            })),
          });
          for (const [lang, obj] of Object.entries(trRes)) {
            if (!obj) continue;
            if (obj.title) titleObj[lang] = obj.title;
            if (obj.badge_feature) badgeObj[lang] = obj.badge_feature;
            if (obj.hero_card_subtitle) heroSubObj[lang] = obj.hero_card_subtitle;
            if (obj.summary) sumObj[lang] = obj.summary;
          }
        } catch {}
      }

      await query(
        `UPDATE villas
         SET title_i18n = $1::jsonb, badge_feature_i18n = $2::jsonb, hero_card_subtitle_i18n = $3::jsonb,
             summary_i18n = $4::jsonb, specs_json = $5::jsonb, updated_at = NOW()
         WHERE id = $6`,
        [
          JSON.stringify(titleObj),
          JSON.stringify(badgeObj),
          JSON.stringify(heroSubObj),
          JSON.stringify(sumObj),
          JSON.stringify(cleanedSpecs),
          v.id,
        ]
      );
    }
  } catch (err) {
    console.error('[cleanup] Stale seed i18n cleanup warning:', err);
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function slugify(s: string): string {
  const map: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', İ: 'i', ö: 'o', ş: 's', ü: 'u' };
  return s
    .replace(/[çğıİöşü]/gi, (m) => map[m.toLowerCase()] || m)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'villa';
}

function getBaseUrl(req: FastifyRequest): string {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.headers.host || 'localhost:4000';
  return `${proto}://${host}`;
}

function absUrl(base: string, u: string): string {
  if (!u) return '';
  if (u.startsWith('http://') || u.startsWith('https://')) return u;
  return `${base}${u.startsWith('/') ? '' : '/'}${u}`;
}

function formatPhoto(base: string, p: any) {
  return {
    ...p,
    thumb_url: absUrl(base, p.thumb_url),
    full_url: absUrl(base, p.full_url),
  };
}

function formatVilla(base: string, v: any, photos: any[]) {
  const formattedPhotos = photos.map((p) => formatPhoto(base, p));
  const cover = formattedPhotos.find((p) => p.is_cover) || formattedPhotos[0] || null;
  return {
    ...v,
    net_yield_pct: Number(v.net_yield_pct || 0),
    video_url: absUrl(base, v.video_url || ''),
    floor_plan_url: absUrl(base, v.floor_plan_url || ''),
    cover_thumb_url: cover ? cover.thumb_url : '',
    cover_full_url: cover ? cover.full_url : '',
    photo_count: formattedPhotos.length,
    photos: formattedPhotos,
  };
}

async function getSettings() {
  const res = await query<{ value: any }>('SELECT value FROM site_settings WHERE key = $1', ['general']);
  return res.rows[0]?.value || DEFAULT_SETTINGS;
}

async function migrateLegacyContactSettings(): Promise<void> {
  try {
    const res = await query<{ value: any }>('SELECT value FROM site_settings WHERE key = $1', ['general']);
    const cur = res.rows[0]?.value;
    if (!cur?.contact) return;

    const rawJson = JSON.stringify(cur.contact);
    const hasLegacyContact =
      /555\s*01\s*94|90212555019|Selin Demir|Kerem Aksoy|Elena Volkov|Tariq Al-Mansoor|Bulvarı No: 18/i.test(rawJson);

    if (!hasLegacyContact) return;

    const nextContact = {
      ...cur.contact,
      main_phone:
        /555\s*01\s*94/i.test(String(cur.contact.main_phone || ''))
          ? DEFAULT_SETTINGS.contact.main_phone
          : cur.contact.main_phone,
      main_whatsapp:
        /90212555019/i.test(String(cur.contact.main_whatsapp || ''))
          ? DEFAULT_SETTINGS.contact.main_whatsapp
          : cur.contact.main_whatsapp,
      email:
        /lookvilla\.istanbul|lookrealty\.istanbul/i.test(String(cur.contact.email || ''))
          ? ''
          : cur.contact.email,
      address:
        /Bulvarı No: 18/i.test(JSON.stringify(cur.contact.address || {}))
          ? DEFAULT_SETTINGS.contact.address
          : cur.contact.address,
      hours:
        /09:30/i.test(JSON.stringify(cur.contact.hours || {}))
          ? DEFAULT_SETTINGS.contact.hours
          : cur.contact.hours,
      desks: DEFAULT_SETTINGS.contact.desks,
    };

    await query(
      `UPDATE site_settings SET value = $1::jsonb, updated_at = NOW() WHERE key = 'general'`,
      [JSON.stringify({ ...cur, contact: nextContact })]
    );
    console.log('[migration] Updated legacy contact & advisor desks to Sedat Koç & Feyyaz Taşçı');
  } catch (err) {
    console.error('[migration] Contact migration warning:', err);
  }
}

async function start() {
  await initDb();
  await runSeed();
  await migrateLegacyContactSettings();
  await cleanupStaleSeedTranslations();
  await syncTcmbIntoSettings(false);
  startTcmbAutoRefresh();

  const app = Fastify({
    logger: false,
    trustProxy: true,
    bodyLimit: 25 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: process.env.CORS_ORIGIN && process.env.CORS_ORIGIN !== '*' ? process.env.CORS_ORIGIN.split(',') : true,
    credentials: true,
  });

  await app.register(cookie);

  await app.register(multipart, {
    limits: {
      fileSize: 500 * 1024 * 1024, // up to 500 MB for 4K villa video or WhatsApp .zip
      files: 120,
    },
  });

  await app.register(fastifyStatic, {
    root: getUploadsDir(),
    prefix: '/uploads/',
    acceptRanges: true,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Access-Control-Allow-Origin', '*');
    },
  });

  // Healthcheck
  app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));

  // Serve Admin Panel UI
  app.get('/admin', async (_req, reply) => {
    const htmlPath = path.join(__dirname, 'admin-ui.html');
    const html = fs.readFileSync(htmlPath, 'utf-8');
    return reply.type('text/html; charset=utf-8').send(html);
  });
  app.get('/admin/', async (_req, reply) => reply.redirect('/admin'));

  // ==================== AUTH ====================
  app.post('/api/auth/login', async (req, reply) => {
    const { email, password } = (req.body as any) || {};
    if (!email || !password) return reply.code(400).send({ error: 'E-posta ve sifre gerekli.' });

    const res = await query<{ id: number; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
      [String(email).trim().toLowerCase()]
    );
    const user = res.rows[0];
    if (!user || !verifyPassword(String(password), user.password_hash)) {
      return reply.code(401).send({ error: 'E-posta veya sifre hatali.' });
    }

    const token = signToken({ uid: user.id, email: user.email });
    reply.setCookie('lv_admin_token', token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 14,
    });
    return { token, user: { id: user.id, email: user.email } };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie('lv_admin_token', { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const token = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : req.cookies?.lv_admin_token || '';
    const user = token ? verifyToken(token) : null;
    if (!user) return reply.code(401).send({ error: 'Oturum yok' });
    return { user: { id: user.uid, email: user.email } };
  });

  app.put('/api/admin/password', { preHandler: requireAdmin }, async (req, reply) => {
    const { currentPassword, newPassword, newEmail } = (req.body as any) || {};
    const admin = (req as any).adminUser;
    const res = await query<{ id: number; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE id = $1',
      [admin.uid]
    );
    const user = res.rows[0];
    if (!user || !verifyPassword(String(currentPassword || ''), user.password_hash)) {
      return reply.code(400).send({ error: 'Mevcut sifre yanlis.' });
    }
    if (!newPassword || String(newPassword).length < 6) {
      return reply.code(400).send({ error: 'Yeni sifre en az 6 karakter olmali.' });
    }
    const emailToSave = newEmail ? String(newEmail).trim().toLowerCase() : user.email;
    await query('UPDATE users SET email = $1, password_hash = $2 WHERE id = $3', [
      emailToSave,
      hashPassword(String(newPassword)),
      user.id,
    ]);
    return { ok: true, email: emailToSave };
  });

  // ==================== PUBLIC API ====================
  app.get('/api/public/bootstrap', async (req) => {
    const base = getBaseUrl(req);
    const settings = await getSettings();
    const vRes = await query(
      `SELECT * FROM villas WHERE status IN ('published', 'reserved', 'sold') ORDER BY sort_order ASC, id ASC`
    );
    const pRes = await query(`SELECT * FROM villa_photos ORDER BY sort_order ASC, id ASC`);
    const byVilla = new Map<number, any[]>();
    for (const p of pRes.rows) {
      const list = byVilla.get(p.villa_id) || [];
      list.push(p);
      byVilla.set(p.villa_id, list);
    }
    const villas = vRes.rows.map((v) => formatVilla(base, v, byVilla.get(v.id) || []));
    return { settings, villas };
  });

  app.get('/api/public/villas/:key', async (req, reply) => {
    const base = getBaseUrl(req);
    const key = String((req.params as any).key || '').trim().toLowerCase();
    const isNum = /^\d+$/.test(key);
    const vRes = await query(
      `SELECT * FROM villas
       WHERE status IN ('published', 'reserved', 'sold')
         AND (LOWER(slug) = $1 OR LOWER(ref_code) = $1 ${isNum ? 'OR id = ' + Number(key) : ''})
       LIMIT 1`,
      [key]
    );
    const villa = vRes.rows[0];
    if (!villa) return reply.code(404).send({ error: 'Villa bulunamadi.' });

    const pRes = await query('SELECT * FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC', [villa.id]);
    const simRes = await query(
      `SELECT * FROM villas WHERE status IN ('published', 'reserved') AND id != $1 ORDER BY sort_order ASC, id ASC LIMIT 2`,
      [villa.id]
    );
    const simPhotosRes = simRes.rows.length
      ? await query(
          `SELECT * FROM villa_photos WHERE villa_id = ANY($1::int[]) ORDER BY sort_order ASC, id ASC`,
          [simRes.rows.map((r) => r.id)]
        )
      : { rows: [] };
    const simMap = new Map<number, any[]>();
    for (const p of simPhotosRes.rows) {
      const l = simMap.get(p.villa_id) || [];
      l.push(p);
      simMap.set(p.villa_id, l);
    }

    const settings = await getSettings();
    return {
      villa: formatVilla(base, villa, pRes.rows),
      similar: simRes.rows.map((s) => formatVilla(base, s, simMap.get(s.id) || [])),
      settings,
    };
  });

  app.get('/api/public/settings', async () => ({ settings: await getSettings() }));

  app.post('/api/public/inquiries', async (req, reply) => {
    const b = (req.body as any) || {};
    if (!b.contact_info && !b.full_name) {
      return reply.code(400).send({ error: 'Iletisim bilgisi gerekli.' });
    }
    await query(
      `INSERT INTO inquiries (full_name, preferred_lang, contact_info, villa_ref, message)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        String(b.full_name || '').slice(0, 200),
        String(b.preferred_lang || 'EN').slice(0, 40),
        String(b.contact_info || '').slice(0, 200),
        String(b.villa_ref || '').slice(0, 100),
        String(b.message || '').slice(0, 4000),
      ]
    );
    return { ok: true };
  });

  // ==================== ADMIN VILLAS API ====================
  app.get('/api/admin/villas', { preHandler: requireAdmin }, async (req) => {
    const base = getBaseUrl(req);
    const vRes = await query('SELECT * FROM villas ORDER BY sort_order ASC, id ASC');
    const pRes = await query('SELECT * FROM villa_photos ORDER BY sort_order ASC, id ASC');
    const byVilla = new Map<number, any[]>();
    for (const p of pRes.rows) {
      const l = byVilla.get(p.villa_id) || [];
      l.push(p);
      byVilla.set(p.villa_id, l);
    }
    return { villas: vRes.rows.map((v) => formatVilla(base, v, byVilla.get(v.id) || [])) };
  });

  app.get('/api/admin/villas/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const base = getBaseUrl(req);
    const id = Number((req.params as any).id);
    const vRes = await query('SELECT * FROM villas WHERE id = $1', [id]);
    if (!vRes.rows[0]) return reply.code(404).send({ error: 'Bulunamadi' });
    const pRes = await query('SELECT * FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC', [id]);
    return { villa: formatVilla(base, vRes.rows[0], pRes.rows) };
  });

  app.post('/api/admin/villas', { preHandler: requireAdmin }, async (req) => {
    const b = (req.body as any) || {};
    const rawTitle = b.title_i18n?.TR || b.title_i18n?.EN || b.ref_code || 'Yeni Villa';
    let slug = slugify(b.slug || rawTitle);
    const exists = await query('SELECT id FROM villas WHERE slug = $1', [slug]);
    if (exists.rows.length > 0) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;

    if (b.is_hero_card) {
      await query('UPDATE villas SET is_hero_card = false');
    }

    const maxOrder = await query<{ m: number }>('SELECT COALESCE(MAX(sort_order), 0)::int AS m FROM villas');
    const sortOrder = b.sort_order ?? (maxOrder.rows[0]?.m || 0) + 1;

    const res = await query<{ id: number }>(
      `INSERT INTO villas (
        slug, ref_code, status, is_featured, is_hero_card, sort_order,
        price_usd, gross_m2, net_m2, land_m2, bedrooms, bedrooms_label, bathrooms, has_pool, zone,
        clean_file_verified, citizenship_eligible, listed_at_index, show_yield_card,
        est_annual_rent_usd, net_yield_pct, video_url, tour_3d_url, floor_plan_url,
        title_i18n, badge_feature_i18n, hero_card_subtitle_i18n, summary_i18n, specs_json, dossier_json, yield_note_i18n
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
        $25::jsonb,$26::jsonb,$27::jsonb,$28::jsonb,$29::jsonb,$30::jsonb,$31::jsonb
      ) RETURNING id`,
      [
        slug,
        String(b.ref_code ?? '').trim(),
        b.status || 'published',
        Boolean(b.is_featured ?? true),
        Boolean(b.is_hero_card ?? false),
        Number(sortOrder),
        Number(b.price_usd || 0),
        Number(b.gross_m2 || 0),
        Number(b.net_m2 || 0),
        Number(b.land_m2 || 0),
        resolveBedrooms(b.bedrooms, b.bedrooms_label),
        String(b.bedrooms_label || '').trim(),
        Number(b.bathrooms || 0),
        Boolean(b.has_pool ?? false),
        String(b.zone ?? '').trim(),
        Boolean(b.clean_file_verified ?? true),
        Boolean(b.citizenship_eligible ?? true),
        Boolean(b.listed_at_index ?? true),
        Boolean(b.show_yield_card ?? (Number(b.est_annual_rent_usd || 0) > 0 || Number(b.net_yield_pct || 0) > 0)),
        Number(b.est_annual_rent_usd || 0),
        Number(b.net_yield_pct || 0),
        toRelativeUploadsPath(String(b.video_url || '')),
        String(b.tour_3d_url || '').trim(),
        toRelativeUploadsPath(String(b.floor_plan_url || '')),
        JSON.stringify(b.title_i18n || { TR: rawTitle }),
        JSON.stringify(b.badge_feature_i18n || {}),
        JSON.stringify(b.hero_card_subtitle_i18n || {}),
        JSON.stringify(b.summary_i18n || {}),
        JSON.stringify(sanitizeExtraSpecs(b.specs_json)),
        JSON.stringify(sanitizeDossierRows(b.dossier_json)),
        JSON.stringify(b.yield_note_i18n || {}),
      ]
    );
    return { id: res.rows[0].id, slug };
  });

  app.put('/api/admin/villas/reorder', { preHandler: requireAdmin }, async (req) => {
    const { villaIds } = (req.body as any) || {};
    if (Array.isArray(villaIds)) {
      for (let i = 0; i < villaIds.length; i++) {
        await query('UPDATE villas SET sort_order = $1 WHERE id = $2', [i + 1, Number(villaIds[i])]);
      }
    }
    return { ok: true };
  });

  app.put('/api/admin/villas/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as any).id);
    const b = (req.body as any) || {};
    const existing = await query('SELECT * FROM villas WHERE id = $1', [id]);
    if (!existing.rows[0]) return reply.code(404).send({ error: 'Villa bulunamadi' });

    let slug = b.slug ? slugify(b.slug) : existing.rows[0].slug;
    const conflict = await query('SELECT id FROM villas WHERE slug = $1 AND id != $2', [slug, id]);
    if (conflict.rows.length > 0) slug = `${slug}-${id}`;

    if (b.is_hero_card) {
      await query('UPDATE villas SET is_hero_card = false WHERE id != $1', [id]);
    }

    const prevVideoUrl = toRelativeUploadsPath(existing.rows[0].video_url || '');
    const nextVideoUrl = toRelativeUploadsPath(String(b.video_url ?? existing.rows[0].video_url ?? ''));
    const nextFloorPlanUrl = toRelativeUploadsPath(String(b.floor_plan_url ?? existing.rows[0].floor_plan_url ?? ''));
    if (prevVideoUrl && prevVideoUrl !== nextVideoUrl) {
      removeUploadedFile(prevVideoUrl);
    }

    await query(
      `UPDATE villas SET
        slug = $1, ref_code = $2, status = $3, is_featured = $4, is_hero_card = $5, sort_order = $6,
        price_usd = $7, gross_m2 = $8, net_m2 = $9, land_m2 = $10, bedrooms = $11, bedrooms_label = $12,
        bathrooms = $13, has_pool = $14, zone = $15, clean_file_verified = $16, citizenship_eligible = $17,
        listed_at_index = $18, show_yield_card = $19, est_annual_rent_usd = $20, net_yield_pct = $21,
        video_url = $22, tour_3d_url = $23, floor_plan_url = $24,
        title_i18n = $25::jsonb, badge_feature_i18n = $26::jsonb, hero_card_subtitle_i18n = $27::jsonb,
        summary_i18n = $28::jsonb, specs_json = $29::jsonb, dossier_json = $30::jsonb, yield_note_i18n = $31::jsonb,
        updated_at = NOW()
       WHERE id = $32`,
      [
        slug,
        b.ref_code ?? existing.rows[0].ref_code,
        b.status ?? existing.rows[0].status,
        Boolean(b.is_featured ?? existing.rows[0].is_featured),
        Boolean(b.is_hero_card ?? existing.rows[0].is_hero_card),
        Number(b.sort_order ?? existing.rows[0].sort_order),
        Number(b.price_usd ?? existing.rows[0].price_usd),
        Number(b.gross_m2 ?? existing.rows[0].gross_m2),
        Number(b.net_m2 ?? existing.rows[0].net_m2),
        Number(b.land_m2 ?? existing.rows[0].land_m2),
        resolveBedrooms(b.bedrooms ?? existing.rows[0].bedrooms, b.bedrooms_label ?? existing.rows[0].bedrooms_label),
        String(b.bedrooms_label ?? existing.rows[0].bedrooms_label).trim(),
        Number(b.bathrooms ?? existing.rows[0].bathrooms),
        Boolean(b.has_pool ?? existing.rows[0].has_pool),
        String(b.zone ?? existing.rows[0].zone).trim(),
        Boolean(b.clean_file_verified ?? existing.rows[0].clean_file_verified),
        Boolean(b.citizenship_eligible ?? existing.rows[0].citizenship_eligible),
        Boolean(b.listed_at_index ?? existing.rows[0].listed_at_index),
        Boolean(b.show_yield_card ?? existing.rows[0].show_yield_card),
        Number(b.est_annual_rent_usd ?? existing.rows[0].est_annual_rent_usd),
        Number(b.net_yield_pct ?? existing.rows[0].net_yield_pct),
        nextVideoUrl,
        String(b.tour_3d_url ?? existing.rows[0].tour_3d_url).trim(),
        nextFloorPlanUrl,
        JSON.stringify(stripStaleSeedLangs(b.title_i18n ?? existing.rows[0].title_i18n, b.summary_i18n ?? existing.rows[0].summary_i18n).titleObj),
        JSON.stringify(b.badge_feature_i18n ?? existing.rows[0].badge_feature_i18n),
        JSON.stringify(b.hero_card_subtitle_i18n ?? existing.rows[0].hero_card_subtitle_i18n),
        JSON.stringify(stripStaleSeedLangs(b.title_i18n ?? existing.rows[0].title_i18n, b.summary_i18n ?? existing.rows[0].summary_i18n).sumObj),
        JSON.stringify(Array.isArray(b.specs_json) ? sanitizeExtraSpecs(b.specs_json) : sanitizeExtraSpecs(existing.rows[0].specs_json)),
        JSON.stringify(Array.isArray(b.dossier_json) ? sanitizeDossierRows(b.dossier_json) : sanitizeDossierRows(existing.rows[0].dossier_json)),
        JSON.stringify(b.yield_note_i18n ?? existing.rows[0].yield_note_i18n),
        id,
      ]
    );

    const base = getBaseUrl(req);
    const updated = await query('SELECT * FROM villas WHERE id = $1', [id]);
    const photos = await query('SELECT * FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC', [id]);
    return { villa: formatVilla(base, updated.rows[0], photos.rows) };
  });

  app.delete('/api/admin/villas/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as any).id);
    const vRes = await query<{ video_url: string; floor_plan_url: string }>(
      'SELECT video_url, floor_plan_url FROM villas WHERE id = $1',
      [id]
    );
    if (vRes.rows[0]) {
      removeUploadedFile(vRes.rows[0].video_url || '');
      removeUploadedFile(vRes.rows[0].floor_plan_url || '');
    }
    const photos = await query<{ thumb_url: string; full_url: string }>(
      'SELECT thumb_url, full_url FROM villa_photos WHERE villa_id = $1',
      [id]
    );
    for (const p of photos.rows) {
      removeUploadedFile(p.thumb_url);
      removeUploadedFile(p.full_url);
    }
    await query('DELETE FROM villas WHERE id = $1', [id]);
    return { ok: true };
  });

  // ==================== VILLA VIDEO UPLOAD API ====================
  app.post('/api/admin/villas/:id/video', { preHandler: requireAdmin }, async (req, reply) => {
    const base = getBaseUrl(req);
    const villaId = Number((req.params as any).id);
    const vCheck = await query<{ id: number; video_url: string }>('SELECT id, video_url FROM villas WHERE id = $1', [villaId]);
    if (!vCheck.rows[0]) return reply.code(404).send({ error: 'Villa bulunamadi' });

    const part = await req.file();
    if (!part) return reply.code(400).send({ error: 'Video dosyasi bulunamadi.' });

    const fname = part.filename || 'villa-video.mp4';
    const mime = part.mimetype || '';
    const isVideo = mime.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(fname);
    if (!isVideo) {
      part.file.resume();
      return reply.code(400).send({ error: 'Sadece video dosyalari (.mp4, .mov, .webm, .m4v) yuklenebilir.' });
    }

    try {
      const saved = await saveVideoStream(villaId, fname, mime, part.file);
      const prevUrl = vCheck.rows[0].video_url || '';
      if (prevUrl && toRelativeUploadsPath(prevUrl) !== saved.videoUrl) {
        removeUploadedFile(prevUrl);
      }
      await query('UPDATE villas SET video_url = $1, updated_at = NOW() WHERE id = $2', [saved.videoUrl, villaId]);
      return { ok: true, video_url: absUrl(base, saved.videoUrl) };
    } catch (err: any) {
      console.error('[video-upload] Failed:', err);
      return reply.code(400).send({ error: err?.message || 'Video yuklenemedi.' });
    }
  });

  app.delete('/api/admin/villas/:id/video', { preHandler: requireAdmin }, async (req, reply) => {
    const villaId = Number((req.params as any).id);
    const vCheck = await query<{ id: number; video_url: string }>('SELECT id, video_url FROM villas WHERE id = $1', [villaId]);
    if (!vCheck.rows[0]) return reply.code(404).send({ error: 'Villa bulunamadi' });

    if (vCheck.rows[0].video_url) {
      removeUploadedFile(vCheck.rows[0].video_url);
    }
    await query("UPDATE villas SET video_url = '', updated_at = NOW() WHERE id = $1", [villaId]);
    return { ok: true };
  });

  // ==================== PHOTO UPLOAD & SORTING API ====================
  app.post('/api/admin/villas/:id/photos', { preHandler: requireAdmin }, async (req, reply) => {
    const base = getBaseUrl(req);
    const villaId = Number((req.params as any).id);
    const vCheck = await query('SELECT id FROM villas WHERE id = $1', [villaId]);
    if (!vCheck.rows[0]) return reply.code(404).send({ error: 'Villa bulunamadi' });

    const existingRes = await query<{ cnt: string; max_ord: number }>(
      'SELECT COUNT(*)::text AS cnt, COALESCE(MAX(sort_order), -1)::int AS max_ord FROM villa_photos WHERE villa_id = $1',
      [villaId]
    );
    let hasCover = Number(existingRes.rows[0]?.cnt || 0) > 0;
    let nextOrder = (existingRes.rows[0]?.max_ord ?? -1) + 1;
    let defaultCategory = 'exterior';

    const rawItems: Array<{ name: string; data: Buffer }> = [];
    const parts = req.parts();
    for await (const part of parts) {
      if (part.type === 'field') {
        if (part.fieldname === 'category' && part.value) {
          defaultCategory = String(part.value);
        }
      } else if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (!buf.length) continue;
        const fname = part.filename || 'photo.jpg';
        if (/\.zip$/i.test(fname) || part.mimetype === 'application/zip' || part.mimetype === 'application/x-zip-compressed') {
          const extracted = extractImagesFromZip(buf);
          rawItems.push(...extracted);
        } else {
          rawItems.push({ name: fname, data: buf });
        }
      }
    }

    const inserted: any[] = [];
    for (const item of rawItems) {
      try {
        const proc = await processImageBuffer(villaId, item.name, item.data);
        const isCover = !hasCover;
        if (isCover) hasCover = true;
        const ins = await query(
          `INSERT INTO villa_photos (villa_id, orig_name, thumb_url, full_url, width, height, category, is_cover, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [villaId, proc.origName, proc.thumbUrl, proc.fullUrl, proc.width, proc.height, defaultCategory, isCover, nextOrder++]
        );
        inserted.push(formatPhoto(base, ins.rows[0]));
      } catch (err) {
        console.error('[upload] Failed processing image:', item.name, err);
      }
    }

    return { uploaded: inserted.length, photos: inserted };
  });

  app.put('/api/admin/villas/:id/photos/reorder', { preHandler: requireAdmin }, async (req) => {
    const base = getBaseUrl(req);
    const villaId = Number((req.params as any).id);
    const { photoIds, coverId } = (req.body as any) || {};

    if (Array.isArray(photoIds)) {
      for (let i = 0; i < photoIds.length; i++) {
        await query('UPDATE villa_photos SET sort_order = $1 WHERE id = $2 AND villa_id = $3', [
          i,
          Number(photoIds[i]),
          villaId,
        ]);
      }
    }

    if (coverId) {
      await query('UPDATE villa_photos SET is_cover = (id = $1) WHERE villa_id = $2', [Number(coverId), villaId]);
    } else {
      // Ensure at least 1 cover exists
      const hasCov = await query('SELECT id FROM villa_photos WHERE villa_id = $1 AND is_cover = true', [villaId]);
      if (hasCov.rows.length === 0) {
        await query(
          `UPDATE villa_photos SET is_cover = true
           WHERE id = (SELECT id FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC LIMIT 1)`,
          [villaId]
        );
      }
    }

    const pRes = await query('SELECT * FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC', [villaId]);
    return { photos: pRes.rows.map((p) => formatPhoto(base, p)) };
  });

  app.put('/api/admin/photos/:photoId', { preHandler: requireAdmin }, async (req, reply) => {
    const base = getBaseUrl(req);
    const photoId = Number((req.params as any).photoId);
    const b = (req.body as any) || {};
    const cur = await query('SELECT * FROM villa_photos WHERE id = $1', [photoId]);
    const photo = cur.rows[0];
    if (!photo) return reply.code(404).send({ error: 'Fotograf bulunamadi' });

    if (b.is_cover === true) {
      await query('UPDATE villa_photos SET is_cover = (id = $1) WHERE villa_id = $2', [photoId, photo.villa_id]);
    }

    const updated = await query(
      `UPDATE villa_photos
       SET category = $1, caption_i18n = $2::jsonb
       WHERE id = $3 RETURNING *`,
      [
        b.category ?? photo.category,
        JSON.stringify(b.caption_i18n ?? photo.caption_i18n),
        photoId,
      ]
    );
    return { photo: formatPhoto(base, updated.rows[0]) };
  });

  app.post('/api/admin/villas/:id/photos/bulk-category', { preHandler: requireAdmin }, async (req) => {
    const villaId = Number((req.params as any).id);
    const { photoIds, category } = (req.body as any) || {};
    if (Array.isArray(photoIds) && photoIds.length && category) {
      await query(
        'UPDATE villa_photos SET category = $1 WHERE villa_id = $2 AND id = ANY($3::int[])',
        [String(category), villaId, photoIds.map(Number)]
      );
    }
    return { ok: true };
  });

  app.post('/api/admin/villas/:id/photos/bulk-delete', { preHandler: requireAdmin }, async (req) => {
    const villaId = Number((req.params as any).id);
    const { photoIds } = (req.body as any) || {};
    if (Array.isArray(photoIds) && photoIds.length) {
      const delRes = await query<{ thumb_url: string; full_url: string }>(
        'DELETE FROM villa_photos WHERE villa_id = $1 AND id = ANY($2::int[]) RETURNING thumb_url, full_url',
        [villaId, photoIds.map(Number)]
      );
      for (const p of delRes.rows) {
        removeUploadedFile(p.thumb_url);
        removeUploadedFile(p.full_url);
      }
      const hasCov = await query('SELECT id FROM villa_photos WHERE villa_id = $1 AND is_cover = true', [villaId]);
      if (hasCov.rows.length === 0) {
        await query(
          `UPDATE villa_photos SET is_cover = true
           WHERE id = (SELECT id FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC LIMIT 1)`,
          [villaId]
        );
      }
    }
    return { ok: true };
  });

  app.delete('/api/admin/photos/:photoId', { preHandler: requireAdmin }, async (req) => {
    const photoId = Number((req.params as any).photoId);
    const del = await query<{ villa_id: number; thumb_url: string; full_url: string; is_cover: boolean }>(
      'DELETE FROM villa_photos WHERE id = $1 RETURNING villa_id, thumb_url, full_url, is_cover',
      [photoId]
    );
    const row = del.rows[0];
    if (row) {
      removeUploadedFile(row.thumb_url);
      removeUploadedFile(row.full_url);
      if (row.is_cover) {
        await query(
          `UPDATE villa_photos SET is_cover = true
           WHERE id = (SELECT id FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC LIMIT 1)`,
          [row.villa_id]
        );
      }
    }
    return { ok: true };
  });

  // ==================== AI AUTO-TRANSLATE & ADMIN SETTINGS ====================
  app.get('/api/admin/ai-config', { preHandler: requireAdmin }, async () => {
    const cfg = await getAiConfig();
    return { hasKey: cfg.hasKey, provider: cfg.provider, maskedKey: cfg.maskedKey };
  });

  app.put('/api/admin/ai-config', { preHandler: requireAdmin }, async (req) => {
    const { apiKey } = (req.body as any) || {};
    const cfg = await saveAiApiKey(String(apiKey ?? ''));
    return { ok: true, hasKey: cfg.hasKey, provider: cfg.provider, maskedKey: cfg.maskedKey };
  });

  app.post('/api/admin/translate', { preHandler: requireAdmin }, async (req, reply) => {
    const { sourceLang, fields } = (req.body as any) || {};
    try {
      const translations = await translateVillaContent(String(sourceLang || 'TR'), fields || {});
      return { ok: true, translations };
    } catch (err: any) {
      console.error('[translate] Failed:', err);
      return reply.code(400).send({ error: err?.message || 'Ceviri sirasinda hata olustu.' });
    }
  });

  app.post('/api/admin/villas/:id/ai-automate', { preHandler: requireAdmin }, async (req, reply) => {
    const base = getBaseUrl(req);
    const id = Number((req.params as any).id);
    const body = (req.body as any) || {};
    const roughNotes = String(body.roughNotes || '');
    const arrangePhotos = body.arrangePhotos !== false;
    const generateCopy = body.generateCopy !== false;

    const existingRes = await query('SELECT * FROM villas WHERE id = $1', [id]);
    const existing = existingRes.rows[0];
    if (!existing) return reply.code(404).send({ error: 'Villa bulunamadi' });

    try {
      const arrangeRes = arrangePhotos
        ? await arrangeVillaPhotosWithAi(id)
        : { photosAnalyzed: 0, coverPhotoId: null as number | null, visualFeatures: [] as string[] };

      if (generateCopy) {
        const gen = await generateVillaListingWithAi({
          roughNotes,
          currentVilla: existing,
          visualFeatures: arrangeRes.visualFeatures,
        });

        const ext = gen.extracted_core;
        const nextPrice = ext.price_usd && ext.price_usd > 0 ? ext.price_usd : Number(existing.price_usd || 0);
        const nextGross = ext.gross_m2 && ext.gross_m2 > 0 ? ext.gross_m2 : Number(existing.gross_m2 || 0);
        const nextNet = ext.net_m2 && ext.net_m2 > 0 ? ext.net_m2 : Number(existing.net_m2 || 0);
        const nextLand = ext.land_m2 && ext.land_m2 > 0 ? ext.land_m2 : Number(existing.land_m2 || 0);
        const nextBedsLabel = ext.bedrooms_label || String(existing.bedrooms_label || '').trim();
        const nextBeds = resolveBedrooms(ext.bedrooms ?? existing.bedrooms, nextBedsLabel);
        const nextBaths = ext.bathrooms && ext.bathrooms > 0 ? ext.bathrooms : Number(existing.bathrooms || 0);
        const nextZone = ext.zone || String(existing.zone || '').trim();
        const nextPool = typeof ext.has_pool === 'boolean' ? ext.has_pool : Boolean(existing.has_pool);
        const nextCitizenship =
          typeof ext.citizenship_eligible === 'boolean'
            ? ext.citizenship_eligible
            : Boolean(existing.citizenship_eligible);
        const nextCleanFile =
          typeof ext.clean_file_verified === 'boolean'
            ? ext.clean_file_verified
            : Boolean(existing.clean_file_verified);

        const nextTitle = Object.keys(gen.title_i18n).length ? gen.title_i18n : existing.title_i18n;
        const nextBadge = Object.keys(gen.badge_feature_i18n).length ? gen.badge_feature_i18n : existing.badge_feature_i18n;
        const nextHeroSub = Object.keys(gen.hero_card_subtitle_i18n).length
          ? gen.hero_card_subtitle_i18n
          : existing.hero_card_subtitle_i18n;
        const nextSummary = Object.keys(gen.summary_i18n).length ? gen.summary_i18n : existing.summary_i18n;
        const nextSpecs = mergeExtraSpecs(existing.specs_json, gen.extra_specs);

        let nextSlug = String(existing.slug || '').trim();
        if (!nextSlug || nextSlug.startsWith('yeni-villa')) {
          const slugBase = existing.ref_code || (nextTitle as any)?.TR || (nextTitle as any)?.EN || nextSlug;
          let cand = slugify(String(slugBase || 'villa'));
          const conflict = await query('SELECT id FROM villas WHERE slug = $1 AND id != $2', [cand, id]);
          if (conflict.rows.length > 0) cand = `${cand}-${id}`;
          nextSlug = cand;
        }

        await query(
          `UPDATE villas SET
            slug = $1, price_usd = $2, gross_m2 = $3, net_m2 = $4, land_m2 = $5,
            bedrooms = $6, bedrooms_label = $7, bathrooms = $8, zone = $9,
            has_pool = $10, citizenship_eligible = $11, clean_file_verified = $12,
            title_i18n = $13::jsonb, badge_feature_i18n = $14::jsonb,
            hero_card_subtitle_i18n = $15::jsonb, summary_i18n = $16::jsonb,
            specs_json = $17::jsonb, updated_at = NOW()
           WHERE id = $18`,
          [
            nextSlug,
            nextPrice,
            nextGross,
            nextNet,
            nextLand,
            nextBeds,
            nextBedsLabel,
            nextBaths,
            nextZone,
            nextPool,
            nextCitizenship,
            nextCleanFile,
            JSON.stringify(nextTitle || {}),
            JSON.stringify(nextBadge || {}),
            JSON.stringify(nextHeroSub || {}),
            JSON.stringify(nextSummary || {}),
            JSON.stringify(nextSpecs || []),
            id,
          ]
        );
      }

      const updated = await query('SELECT * FROM villas WHERE id = $1', [id]);
      const photos = await query('SELECT * FROM villa_photos WHERE villa_id = $1 ORDER BY sort_order ASC, id ASC', [id]);
      return {
        ok: true,
        villa: formatVilla(base, updated.rows[0], photos.rows),
        stats: {
          photosAnalyzed: arrangeRes.photosAnalyzed,
          coverPhotoId: arrangeRes.coverPhotoId,
          visualFeatures: arrangeRes.visualFeatures,
          updatedCopy: generateCopy,
        },
      };
    } catch (err: any) {
      console.error('[ai-automate] Failed:', err);
      return reply.code(400).send({ error: err?.message || 'AI otomasyonu sirasinda hata olustu.' });
    }
  });

  app.post('/api/admin/rates/sync-tcmb', { preHandler: requireAdmin }, async (_req, reply) => {
    const tcmb = await syncTcmbIntoSettings(true);
    if (!tcmb) {
      return reply.code(502).send({ error: 'TCMB sunucusundan kur alinamadi.' });
    }
    return { ok: true, tcmb, settings: await getSettings() };
  });

  app.get('/api/admin/settings', { preHandler: requireAdmin }, async () => ({
    settings: await getSettings(),
  }));

  app.put('/api/admin/settings', { preHandler: requireAdmin }, async (req) => {
    const { settings } = (req.body as any) || {};
    await query(
      `INSERT INTO site_settings (key, value, updated_at)
       VALUES ('general', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(settings || DEFAULT_SETTINGS)]
    );
    return { ok: true, settings };
  });

  app.get('/api/admin/inquiries', { preHandler: requireAdmin }, async () => {
    const res = await query('SELECT * FROM inquiries ORDER BY created_at DESC LIMIT 200');
    return { inquiries: res.rows };
  });

  app.put('/api/admin/inquiries/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as any).id);
    const { status } = (req.body as any) || {};
    await query('UPDATE inquiries SET status = $1 WHERE id = $2', [String(status || 'contacted'), id]);
    return { ok: true };
  });

  app.delete('/api/admin/inquiries/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as any).id);
    await query('DELETE FROM inquiries WHERE id = $1', [id]);
    return { ok: true };
  });

  const port = Number(process.env.PORT || 4000);
  const host = process.env.HOST || '0.0.0.0';
  await app.listen({ port, host });
  console.log(`[server] LOOK VILLA API & Admin running at http://localhost:${port} (Admin: http://localhost:${port}/admin)`);
}

start().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});
