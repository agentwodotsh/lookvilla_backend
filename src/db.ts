import pg from 'pg';
import type { PGlite } from '@electric-sql/pglite';
import path from 'node:path';
import fs from 'node:fs';

export interface QueryResult<T = any> {
  rows: T[];
}

let pgPool: pg.Pool | null = null;
let pglite: PGlite | null = null;

export async function initDb(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl) {
    pgPool = new pg.Pool({ connectionString: dbUrl });
    await pgPool.query('SELECT 1');
    console.log('[db] Connected to PostgreSQL via DATABASE_URL');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const dataDir = process.env.PGLITE_DIR || path.resolve(process.cwd(), 'data', 'pglite');
    fs.mkdirSync(dataDir, { recursive: true });
    pglite = new PGlite(dataDir);
    await pglite.waitReady;
    console.log(`[db] Running embedded PostgreSQL 17 (PGlite) at ${dataDir}`);
  }

  await runMigrations();
}

export async function query<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
  if (pgPool) {
    const res = await pgPool.query(sql, params);
    return { rows: res.rows as T[] };
  }
  if (pglite) {
    const res = await pglite.query<T>(sql, params);
    return { rows: res.rows };
  }
  throw new Error('Database not initialized');
}

async function runMigrations(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS villas (
      id SERIAL PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      ref_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      is_featured BOOLEAN NOT NULL DEFAULT false,
      is_hero_card BOOLEAN NOT NULL DEFAULT false,
      sort_order INTEGER NOT NULL DEFAULT 0,
      price_usd INTEGER NOT NULL DEFAULT 0,
      gross_m2 INTEGER NOT NULL DEFAULT 0,
      net_m2 INTEGER NOT NULL DEFAULT 0,
      land_m2 INTEGER NOT NULL DEFAULT 0,
      bedrooms INTEGER NOT NULL DEFAULT 0,
      bedrooms_label TEXT NOT NULL DEFAULT '',
      bathrooms INTEGER NOT NULL DEFAULT 0,
      has_pool BOOLEAN NOT NULL DEFAULT true,
      zone TEXT NOT NULL DEFAULT 'TEPEKENT ZONE B',
      clean_file_verified BOOLEAN NOT NULL DEFAULT true,
      citizenship_eligible BOOLEAN NOT NULL DEFAULT true,
      listed_at_index BOOLEAN NOT NULL DEFAULT true,
      show_yield_card BOOLEAN NOT NULL DEFAULT true,
      est_annual_rent_usd INTEGER NOT NULL DEFAULT 0,
      net_yield_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
      video_url TEXT NOT NULL DEFAULT '',
      tour_3d_url TEXT NOT NULL DEFAULT '',
      floor_plan_url TEXT NOT NULL DEFAULT '',
      title_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      badge_feature_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      hero_card_subtitle_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      summary_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      specs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      dossier_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      yield_note_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS villa_photos (
      id SERIAL PRIMARY KEY,
      villa_id INTEGER NOT NULL REFERENCES villas(id) ON DELETE CASCADE,
      orig_name TEXT NOT NULL DEFAULT '',
      thumb_url TEXT NOT NULL,
      full_url TEXT NOT NULL,
      width INTEGER NOT NULL DEFAULT 0,
      height INTEGER NOT NULL DEFAULT 0,
      category TEXT NOT NULL DEFAULT 'exterior',
      caption_i18n JSONB NOT NULL DEFAULT '{}'::jsonb,
      is_cover BOOLEAN NOT NULL DEFAULT false,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_villa_photos_villa_sort ON villa_photos(villa_id, sort_order, id)`,
    `CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,
    `CREATE TABLE IF NOT EXISTS inquiries (
      id SERIAL PRIMARY KEY,
      full_name TEXT NOT NULL DEFAULT '',
      preferred_lang TEXT NOT NULL DEFAULT 'EN',
      contact_info TEXT NOT NULL DEFAULT '',
      villa_ref TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`
  ];

  for (const stmt of statements) {
    await query(stmt);
  }
}
