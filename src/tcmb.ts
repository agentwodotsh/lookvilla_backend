import { query } from './db.js';
import { DEFAULT_SETTINGS } from './seed.js';

export interface TcmbRatesResult {
  TRY: number;       // 1 USD in TRY (TCMB ForexSelling)
  EUR: number;       // 1 USD in EUR (USD_TRY / EUR_TRY)
  eurTry: number;    // 1 EUR in TRY (for display)
  bulletinDate: string;
  bulletinNo: string;
  fetchedAt: string;
  source: 'TCMB';
}

let cachedTcmb: TcmbRatesResult | null = null;
let lastFetchMs = 0;
const REFRESH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

function extractCurrencyTag(xml: string, code: string, tag: string): number {
  const blockRe = new RegExp(
    `<Currency[^>]*CurrencyCode="${code}"[^>]*>([\\s\\S]*?)<\\/Currency>`,
    'i'
  );
  const block = xml.match(blockRe)?.[1] || '';
  if (!block) return 0;
  const valStr = block.match(new RegExp(`<${tag}>([^<]+)<\\/${tag}>`, 'i'))?.[1]?.trim() || '';
  const num = Number(valStr.replace(',', '.'));
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export async function fetchTcmbRatesFromXml(): Promise<TcmbRatesResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://www.tcmb.gov.tr/kurlar/today.xml', {
      signal: controller.signal,
      headers: {
        'User-Agent': 'LookVilla-TCMB-Sync/1.0',
        Accept: 'application/xml,text/xml,*/*',
      },
    });
    if (!res.ok) {
      throw new Error(`TCMB HTTP ${res.status}`);
    }
    const xml = await res.text();

    const bulletinDate = xml.match(/Tarih="([^"]+)"/i)?.[1] || '';
    const bulletinNo = xml.match(/Bulten_No="([^"]+)"/i)?.[1] || '';

    const usdTry =
      extractCurrencyTag(xml, 'USD', 'ForexSelling') ||
      extractCurrencyTag(xml, 'USD', 'BanknoteSelling') ||
      extractCurrencyTag(xml, 'USD', 'ForexBuying');

    const eurTry =
      extractCurrencyTag(xml, 'EUR', 'ForexSelling') ||
      extractCurrencyTag(xml, 'EUR', 'BanknoteSelling') ||
      extractCurrencyTag(xml, 'EUR', 'ForexBuying');

    if (!usdTry || !eurTry) {
      throw new Error('TCMB XML icinden USD/EUR kuru okunamadi.');
    }

    const usdToEur = Number((usdTry / eurTry).toFixed(4));
    const usdToTry = Number(usdTry.toFixed(4));

    const result: TcmbRatesResult = {
      TRY: usdToTry,
      EUR: usdToEur,
      eurTry: Number(eurTry.toFixed(4)),
      bulletinDate,
      bulletinNo,
      fetchedAt: new Date().toISOString(),
      source: 'TCMB',
    };

    cachedTcmb = result;
    lastFetchMs = Date.now();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function syncTcmbIntoSettings(force = false): Promise<TcmbRatesResult | null> {
  if (!force && cachedTcmb && Date.now() - lastFetchMs < REFRESH_INTERVAL_MS) {
    return cachedTcmb;
  }
  try {
    const rates = await fetchTcmbRatesFromXml();
    const res = await query<{ value: any }>('SELECT value FROM site_settings WHERE key = $1', ['general']);
    const curSettings = res.rows[0]?.value || { ...DEFAULT_SETTINGS };

    // Update DB automatically unless user explicitly disabled auto_tcmb
    const autoEnabled = curSettings?.rates?.auto_tcmb !== false;
    if (force || autoEnabled) {
      const nextSettings = {
        ...curSettings,
        rates: {
          ...(curSettings.rates || {}),
          TRY: rates.TRY,
          EUR: rates.EUR,
          eur_try: rates.eurTry,
          auto_tcmb: force ? true : autoEnabled,
          source: 'TCMB',
          bulletin_date: rates.bulletinDate,
          bulletin_no: rates.bulletinNo,
          updated_at: rates.fetchedAt,
        },
      };
      await query(
        `INSERT INTO site_settings (key, value, updated_at)
         VALUES ('general', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(nextSettings)]
      );
    }
    return rates;
  } catch (err) {
    console.error('[tcmb] Kur guncelleme uyarisi:', (err as any)?.message || err);
    return cachedTcmb;
  }
}

export function startTcmbAutoRefresh(): void {
  void syncTcmbIntoSettings(false);
  const timer = setInterval(() => {
    void syncTcmbIntoSettings(false);
  }, REFRESH_INTERVAL_MS);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
}
