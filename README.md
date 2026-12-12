# LOOK VILLA — Backend API & Admin Panel

Node.js 22 (Fastify + Sharp) + PostgreSQL 17 tabanli yonetim paneli ve API servisi.

## 1. VPS Uzerinde Konteyner Ile Calistirma (Docker Compose)

```bash
cd web/backend
cp .env.example .env
# .env icinde POSTGRES_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD ve JWT_SECRET degerlerini duzenleyin
docker compose up -d --build
```

- Konteyner varsayilan olarak `127.0.0.1:4000` adresini dinler.
- Cloudflare Tunnel (`cloudflared`) hedefini `http://localhost:4000` adresine yonlendirin.
- Yonetim paneli: `https://<tunnel-domain>/admin`
- Saglik kontrolu: `https://<tunnel-domain>/api/health`

## 2. Yerel Gelistirme (Docker Olmadan)

`DATABASE_URL` tanimli degilse Gomulu PostgreSQL 17 (`PGlite`) otomatik olarak `./data/pglite` dizininde calisir:

```bash
cd web/backend
npm install
npm run dev
```

- API: `http://localhost:4000`
- Admin Paneli: `http://localhost:4000/admin`
- Varsayilan giris: `admin@lookvilla.com` / `LookVilla2026!`

## 3. Statik Frontend (`web/v1`) Ile Baglanti

Tunnel URL hazir oldugunda `web/v1/.env` dosyasini guncelleyip statik cikti alin:

```bash
PUBLIC_API_URL=https://api.sizin-domaininiz.com
```

Ardindan `cd web/v1 && npm run build` calistirildiginda uretilen `dist/` klasoru bu API adresine baglanir.
