import fs from 'node:fs';
import path from 'node:path';
import { query } from './db.js';
import { hashPassword } from './auth.js';
import { processImageBuffer } from './media.js';

export const DEFAULT_SETTINGS = {
  rates: {
    TRY: 51.11,
    EUR: 0.9243,
    auto_tcmb: true,
    source: 'TCMB',
  },
  stats: {
    portfolio_count: '1,040+',
    district_count: '1',
    clean_file_pct: '100%',
    avg_yield: '6.4%',
  },
  contact: {
    main_phone: '+90 (212) 555 01 94',
    main_whatsapp: '902125550194',
    email: 'advisory@lookvilla.istanbul',
    hours: {
      EN: 'Mon – Sun · 09:30 – 19:00 TRT',
      TR: 'Pzt – Paz · 09:30 – 19:00 TSİ',
      RU: 'Пн – Вс · 09:30 – 19:00 TRT',
      AR: 'الإثنين – الأحد · 09:30 – 19:00 بتوقيت إسطنبول',
    },
    address: {
      EN: 'Tepekent Bulvarı No: 18, Büyükçekmece, 34537 Istanbul, Turkey. Private chauffeur transfer from Istanbul Airport (IST) available upon request.',
      TR: 'Tepekent Bulvarı No: 18, Büyükçekmece, 34537 İstanbul. Talep üzerine İstanbul Havalimanı’ndan (IST) özel şoförlü transfer sağlanmaktadır.',
      RU: 'Tepekent Bulvarı No: 18, Бююкчекмедже, 34537 Стамбул, Турция. По запросу предоставляется частный трансфер с водителем из аэропорта Стамбула (IST).',
      AR: 'بوليفارد تبيكنت رقم 18، بيوك جكمجة، 34537 إسطنبول، تركيا. تتوفر خدمة النقل الخاص مع سائق من مطار إسطنبول (IST) عند الطلب.',
    },
    desks: [
      { lang: 'EN', label: 'ENGLISH DESK', title: 'Global Desk', advisor: 'Selin Demir', whatsapp: '902125550194' },
      { lang: 'TR', label: 'TÜRKÇE MASASI', title: 'İstanbul & Yerel', advisor: 'Kerem Aksoy', whatsapp: '902125550195' },
      { lang: 'RU', label: 'РУССКИЙ ОТДЕЛ', title: 'Russia & CIS', advisor: 'Elena Volkov', whatsapp: '902125550196' },
      { lang: 'AR', label: 'المكتب العربي', title: 'GCC Desk', advisor: 'Tariq Al-Mansoor', whatsapp: '902125550197' },
    ],
  },
  price_index: {
    avg_m2_usd: 2210,
    zones: [
      {
        name: {
          EN: 'Zone A · Lakefront Ridge',
          TR: 'A Bölgesi · Göl Cephesi Sırtları',
          RU: 'Зона A · Приозёрный хребет',
          AR: 'المنطقة A · المطلّة على البحيرة',
        },
        plot: '2,400 m²',
        price_m2: '$2,480 / m²',
        change_12m: '+8.4%',
        net_yield: '6.1%',
      },
      {
        name: {
          EN: 'Zone B · Central Avenues',
          TR: 'B Bölgesi · Merkez Bulvarlar',
          RU: 'Зона B · Центральные аллеи',
          AR: 'المنطقة B · الجادات المركزية',
        },
        plot: '2,000 m²',
        price_m2: '$2,210 / m²',
        change_12m: '+7.2%',
        net_yield: '6.4%',
      },
      {
        name: {
          EN: 'Zone C · Olive Grove Estates',
          TR: 'C Bölgesi · Zeytinlik Konakları',
          RU: 'Зона C · Оливковые поместья',
          AR: 'المنطقة C · ضيعات الزيتون',
        },
        plot: '1,800 m²',
        price_m2: '$1,960 / m²',
        change_12m: '+6.8%',
        net_yield: '6.6%',
      },
    ],
  },
};

export async function runSeed(): Promise<void> {
  // 1. Seed default admin user if none exists
  const users = await query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
  if (Number(users.rows[0]?.count || 0) === 0) {
    const email = (process.env.ADMIN_EMAIL || 'admin@lookvilla.com').trim().toLowerCase();
    const pass = process.env.ADMIN_PASSWORD || 'LookVilla2026!';
    await query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [email, hashPassword(pass)]);
    console.log(`[seed] Created initial admin user: ${email}`);
  }

  // 2. Seed site settings if missing
  const settingsRes = await query('SELECT key FROM site_settings WHERE key = $1', ['general']);
  if (settingsRes.rows.length === 0) {
    await query('INSERT INTO site_settings (key, value) VALUES ($1, $2::jsonb)', [
      'general',
      JSON.stringify(DEFAULT_SETTINGS),
    ]);
    console.log('[seed] Created default site_settings');
  }

  // 3. Seed initial 2 sample villas if villas table is empty
  const villasRes = await query<{ count: string }>('SELECT COUNT(*)::text AS count FROM villas');
  if (Number(villasRes.rows[0]?.count || 0) === 0) {
    const sampleVillas = [
      {
        slug: 'sedir',
        ref_code: 'TP-104',
        status: 'published',
        is_featured: true,
        is_hero_card: true,
        sort_order: 1,
        price_usd: 1450000,
        gross_m2: 640,
        net_m2: 565,
        land_m2: 2150,
        bedrooms: 6,
        bedrooms_label: '6 + 1',
        bathrooms: 7,
        has_pool: true,
        zone: 'TEPEKENT ZONE B',
        clean_file_verified: true,
        citizenship_eligible: true,
        listed_at_index: true,
        show_yield_card: true,
        est_annual_rent_usd: 92400,
        net_yield_pct: 6.37,
        title_i18n: {
          TR: 'Villa Sedir',
          EN: 'Villa Sedir',
          RU: 'Вилла Sedir',
          AR: 'فيلا سدير',
        },
        badge_feature_i18n: {
          TR: 'Isıtmalı Havuz · Bahçe',
          EN: 'Heated Pool · Garden',
          RU: 'Подогреваемый бассейн · Сад',
          AR: 'مسبح مدفأ · حديقة',
        },
        hero_card_subtitle_i18n: {
          TR: 'Müstakil Villalar, Temiz Dosya',
          EN: 'Private Villas, Clean File',
          RU: 'Частные виллы, Чистое досье',
          AR: 'فلل خاصة، ملف قانوني نظيف',
        },
        summary_i18n: {
          TR: 'Tepekent B Bölgesi’nde sakin bir 2.150 m² köşe parselde konumlanan Villa Sedir, doğal traverten taş işçiliğini tavandan tabana ısı yalıtımlı cam cephelerle buluşturur. Dört mevsim aile yaşamı veya üst düzey kurumsal kiralama için tasarlanan mülkte müstakil yüzme havuzu, geniş peyzajlı bahçe ve bağımsız müştemilat yer alır.',
          EN: 'Positioned on a quiet 2,150 m² corner parcel in Tepekent Zone B, Villa Sedir pairs local travertine masonry with floor-to-ceiling thermal glazing. Designed for year-round family living or executive leasing, it features a private swimming pool, mature landscaped garden, and independent staff quarters.',
          RU: 'Расположенная на тихом угловом участке 2 150 м² в Зоне B Тепекента, вилла Sedir сочетает отделку натуральным травертином с панорамным термоостеклением. Частный бассейн, ландшафтный сад и отдельный блок для персонала.',
          AR: 'تقع فيلا سدير على قطعة زاوية هادئة بمساحة 2,150 م² في المنطقة B بتبيكنت، وتجمع بين حجر الترافرتين الطبيعي والواجهات الزجاجية الحرارية مع مسبح خاص وحديقة واسعة وجناح مستقل.',
        },
        specs_json: [
          {
            label: { TR: 'Brüt / Net İç Kullanım', EN: 'Gross / Net Interior', RU: 'Общая / чистая площадь', AR: 'المساحة الإجمالية / الصافية' },
            value: { TR: '640 m² / 565 m²', EN: '640 m² / 565 m²', RU: '640 м² / 565 м²', AR: '640 م² / 565 م²' },
            highlight: false,
          },
          {
            label: { TR: 'Müstakil Arsa Payı', EN: 'Private Land Parcel', RU: 'Площадь участка', AR: 'مساحة الأرض الخاصة' },
            value: { TR: '2.150 m²', EN: '2,150 m²', RU: '2 150 м²', AR: '2,150 م²' },
            highlight: false,
          },
          {
            label: { TR: 'Oda / Banyo Sayısı', EN: 'Bedrooms / Bathrooms', RU: 'Спальни / ванные', AR: 'غرف النوم / الحمامات' },
            value: { TR: '6 + 1 / 7 Banyo', EN: '6 + 1 / 7', RU: '6 + 1 / 7', AR: '6 + 1 / 7' },
            highlight: false,
          },
          {
            label: { TR: 'Kat Dağılımı', EN: 'Floor Distribution', RU: 'Этажность и планировка', AR: 'توزيع الطوابق' },
            value: { TR: '3 Kat + Müstakil Müştemilat', EN: '3 Levels + Detached Annex', RU: '3 уровня + гостевой блок', AR: '3 طوابق + ملحق مستقل' },
            highlight: false,
          },
          {
            label: { TR: 'Havuz & Dış Alan', EN: 'Pool & Outdoor', RU: 'Бассейн и терраса', AR: 'المسبح والمساحات الخارجية' },
            value: { TR: 'Özel Yüzme Havuzu · Taş Fırınlı Teras', EN: 'Private Pool · Stone Oven Terrace', RU: 'Частный бассейн · Терраса', AR: 'مسبح خاص · تراس حجري' },
            highlight: false,
          },
          {
            label: { TR: 'Tapu Durumu', EN: 'Title Deed (Tapu)', RU: 'Титул собственности (Tapu)', AR: 'سند الملكية (الطابو)' },
            value: { TR: 'Müstakil Tapu · Takyidatsız', EN: 'Freehold · Unencumbered', RU: 'Полная собственность · Без обременений', AR: 'ملكية حرة · خالٍ من الرهون' },
            highlight: true,
          },
        ],
        dossier_json: [
          {
            title: { TR: 'SPK Resmî Değerleme', EN: 'SPK Official Valuation', RU: 'Официальная оценка SPK', AR: 'تقييم SPK الرسمي' },
            subtitle: { TR: 'Rapor #2026-TR-8841 · $1,440,000', EN: 'Report #2026-TR-8841 · $1,440,000', RU: 'Отчёт #2026-TR-8841 · $1,440,000', AR: 'تقرير #2026-TR-8841 · $1,440,000' },
            status: { TR: 'Hazır', EN: 'Ready', RU: 'Готово', AR: 'جاهز' },
          },
          {
            title: { TR: 'Tapu & Takyidat Kontrolü', EN: 'Tapu & Encumbrance Check', RU: 'Проверка Tapu и обременений', AR: 'فحص الطابو والرهون' },
            subtitle: { TR: 'İpotek veya haciz kaydı yok', EN: 'Zero mortgages or liens', RU: 'Ипотеки и аресты отсутствуют', AR: 'لا توجد رهون أو حجوزات' },
            status: { TR: 'Temiz', EN: 'Clear', RU: 'Чисто', AR: 'نظيف' },
          },
          {
            title: { TR: 'Belediye İskan Belgesi', EN: 'Municipal İskan Permit', RU: 'Муниципальный İskan', AR: 'رخصة الإسكان البلدية' },
            subtitle: { TR: 'Büyükçekmece Belediyesi', EN: 'Büyükçekmece Municipality', RU: 'Муниципалитет Бююкчекмедже', AR: 'بلدية بيوك جكمجة' },
            status: { TR: 'Onaylı', EN: 'Approved', RU: 'Одобрено', AR: 'معتمد' },
          },
        ],
      },
      {
        slug: 'akdeniz',
        ref_code: 'TP-218',
        status: 'published',
        is_featured: true,
        is_hero_card: false,
        sort_order: 2,
        price_usd: 1180000,
        gross_m2: 520,
        net_m2: 455,
        land_m2: 1850,
        bedrooms: 5,
        bedrooms_label: '5 + 1',
        bathrooms: 6,
        has_pool: true,
        zone: 'TEPEKENT ZONE A',
        clean_file_verified: true,
        citizenship_eligible: true,
        listed_at_index: true,
        show_yield_card: true,
        est_annual_rent_usd: 75500,
        net_yield_pct: 6.4,
        title_i18n: {
          TR: 'Villa Akdeniz',
          EN: 'Villa Akdeniz',
          RU: 'Вилла Akdeniz',
          AR: 'فيلا أكدنيز',
        },
        badge_feature_i18n: {
          TR: 'Göl Manzarası · Havuz · Bahçe',
          EN: 'Lake View · Pool · Garden',
          RU: 'Вид на озеро · Бассейн · Сад',
          AR: 'إطلالة بحيرة · مسبح · حديقة',
        },
        hero_card_subtitle_i18n: {
          TR: 'Göl Cepheli Müstakil Villa',
          EN: 'Lakefront Detached Villa',
          RU: 'Частная вилла у озера',
          AR: 'فيلا مستقلة بإطلالة بحيرة',
        },
        summary_i18n: {
          TR: 'Tepekent A Bölgesi üst sırtlarında yer alan Villa Akdeniz, Büyükçekmece Gölü ufkuna açılan geniş ahşap deck terası, özel yüzme havuzu ve yüksek tavanlı yaşam alanlarıyla ferah bir müstakil yaşam sunar.',
          EN: 'Set along the upper ridge of Tepekent Zone A, Villa Akdeniz offers sweeping Büyükçekmece hill and lake views, an expansive timber poolside deck, and bright double-aspect living spaces.',
          RU: 'Расположенная на верхнем хребте Зоны A в Тепекенте, вилла Akdeniz предлагает просторную террасу у бассейна, панорамные виды и светлые жилые залы.',
          AR: 'تقع فيلا أكدنيز على التلال العليا للمنطقة A في تبيكنت، وتتميز بتراس خشبي واسع حول المسبح وإطلالات مفتوحة ومساحات معيشة رحبة.',
        },
        specs_json: [
          {
            label: { TR: 'Brüt / Net İç Kullanım', EN: 'Gross / Net Interior', RU: 'Общая / чистая площадь', AR: 'المساحة الإجمالية / الصافية' },
            value: { TR: '520 m² / 455 m²', EN: '520 m² / 455 m²', RU: '520 м² / 455 м²', AR: '520 م² / 455 م²' },
            highlight: false,
          },
          {
            label: { TR: 'Müstakil Arsa Payı', EN: 'Private Land Parcel', RU: 'Площадь участка', AR: 'مساحة الأرض الخاصة' },
            value: { TR: '1.850 m²', EN: '1,850 m²', RU: '1 850 м²', AR: '1,850 م²' },
            highlight: false,
          },
          {
            label: { TR: 'Oda / Banyo Sayısı', EN: 'Bedrooms / Bathrooms', RU: 'Спальни / ванные', AR: 'غرف النوم / الحمامات' },
            value: { TR: '5 + 1 / 6 Banyo', EN: '5 + 1 / 6', RU: '5 + 1 / 6', AR: '5 + 1 / 6' },
            highlight: false,
          },
          {
            label: { TR: 'Tapu Durumu', EN: 'Title Deed (Tapu)', RU: 'Титул собственности (Tapu)', AR: 'سند الملكية (الطابو)' },
            value: { TR: 'Müstakil Tapu · Takyidatsız', EN: 'Freehold · Unencumbered', RU: 'Полная собственность · Без обременений', AR: 'ملكية حرة · خالٍ من الرهون' },
            highlight: true,
          },
        ],
        dossier_json: [
          {
            title: { TR: 'SPK Resmî Değerleme', EN: 'SPK Official Valuation', RU: 'Официальная оценка SPK', AR: 'تقييم SPK الرسمي' },
            subtitle: { TR: 'Bağımsız Lisanslı Ekspertiz · $1,180,000', EN: 'Independent Licensed Appraisal · $1,180,000', RU: 'Независимая оценка · $1,180,000', AR: 'تقييم رسمي مستقل · $1,180,000' },
            status: { TR: 'Hazır', EN: 'Ready', RU: 'Готово', AR: 'جاهز' },
          },
          {
            title: { TR: 'Tapu & Takyidat Kontrolü', EN: 'Tapu & Encumbrance Check', RU: 'Проверка Tapu и обременений', AR: 'فحص الطابو والرهون' },
            subtitle: { TR: 'İpotek veya haciz kaydı yok', EN: 'Zero mortgages or liens', RU: 'Ипотеки и аресты отсутствуют', AR: 'لا توجد رهون أو حجوزات' },
            status: { TR: 'Temiz', EN: 'Clear', RU: 'Чисто', AR: 'نظيف' },
          },
          {
            title: { TR: 'Belediye İskan Belgesi', EN: 'Municipal İskan Permit', RU: 'Муниципальный İskan', AR: 'رخصة الإسكان البلدية' },
            subtitle: { TR: 'Büyükçekmece Belediyesi', EN: 'Büyükçekmece Municipality', RU: 'Муниципалитет Бююкчекмедже', AR: 'بلدية بيوك جكمجة' },
            status: { TR: 'Onaylı', EN: 'Approved', RU: 'Одобрено', AR: 'معتمد' },
          },
        ],
      },
    ];

    const insertedIds: number[] = [];
    for (const v of sampleVillas) {
      const res = await query<{ id: number }>(
        `INSERT INTO villas (
          slug, ref_code, status, is_featured, is_hero_card, sort_order,
          price_usd, gross_m2, net_m2, land_m2, bedrooms, bedrooms_label, bathrooms, has_pool, zone,
          clean_file_verified, citizenship_eligible, listed_at_index, show_yield_card,
          est_annual_rent_usd, net_yield_pct,
          title_i18n, badge_feature_i18n, hero_card_subtitle_i18n, summary_i18n, specs_json, dossier_json
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
          $22::jsonb,$23::jsonb,$24::jsonb,$25::jsonb,$26::jsonb,$27::jsonb
        ) RETURNING id`,
        [
          v.slug, v.ref_code, v.status, v.is_featured, v.is_hero_card, v.sort_order,
          v.price_usd, v.gross_m2, v.net_m2, v.land_m2, v.bedrooms, v.bedrooms_label, v.bathrooms, v.has_pool, v.zone,
          v.clean_file_verified, v.citizenship_eligible, v.listed_at_index, v.show_yield_card,
          v.est_annual_rent_usd, v.net_yield_pct,
          JSON.stringify(v.title_i18n),
          JSON.stringify(v.badge_feature_i18n),
          JSON.stringify(v.hero_card_subtitle_i18n),
          JSON.stringify(v.summary_i18n),
          JSON.stringify(v.specs_json),
          JSON.stringify(v.dossier_json),
        ]
      );
      insertedIds.push(res.rows[0].id);
    }

    // If local workspace assets exist, seed real photos onto the 2 sample villas so gallery & sorting work out of the box
    const assetsDir = path.resolve(process.cwd(), '..', '..', 'assets');
    if (fs.existsSync(assetsDir) && insertedIds.length >= 2) {
      const villa1Files = [
        { file: 'shoot5-169.jpeg', cat: 'exterior' },
        { file: 'shoot1-169.jpeg', cat: 'exterior' },
        { file: 'shoot2-169.jpeg', cat: 'garden' },
        { file: 'shoot3-169.jpeg', cat: 'garden' },
        { file: 'shoot4-169.jpeg', cat: 'living' },
        { file: 'shoot6-169.jpeg', cat: 'living' },
        { file: 'shoot7-169.jpeg', cat: 'kitchen' },
        { file: 'shoot8-169.jpeg', cat: 'bedroom' },
        { file: 'shoot9-169.jpeg', cat: 'bathroom' },
      ];
      const villa2Files = [
        { file: 'shoot10-169.jpeg', cat: 'exterior' },
        { file: 'shoot11-169.jpeg', cat: 'exterior' },
        { file: 'shoot13-169.jpeg', cat: 'living' },
        { file: 'shoot14-169.jpeg', cat: 'kitchen' },
        { file: 'shoot15-169.jpeg', cat: 'bedroom' },
        { file: 'shoot16-169.jpeg', cat: 'bathroom' },
        { file: 'shoot17-169.jpeg', cat: 'garden' },
      ];

      for (const [vIdx, list] of [villa1Files, villa2Files].entries()) {
        const vid = insertedIds[vIdx];
        let order = 0;
        for (const item of list) {
          const p = path.join(assetsDir, item.file);
          if (!fs.existsSync(p)) continue;
          const processed = await processImageBuffer(vid, item.file, fs.readFileSync(p));
          await query(
            `INSERT INTO villa_photos (villa_id, orig_name, thumb_url, full_url, width, height, category, is_cover, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [vid, processed.origName, processed.thumbUrl, processed.fullUrl, processed.width, processed.height, item.cat, order === 0, order]
          );
          order++;
        }
      }
      console.log('[seed] Seeded initial villas with local WebP photos');
    } else {
      console.log('[seed] Seeded initial villas');
    }
  }
}
