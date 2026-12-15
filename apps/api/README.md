# Truck Khata API

Lightweight Node.js + Express backend for Truck Khata (`apps/web`).
Handles user authentication (PBKDF2 + HMAC bearer tokens) and per-user SQLite database sync (`/api/db`).

## Local development

```bash
cd apps/api
npm install
cp .env.example .env
npm run dev
```

The server listens on `http://localhost:8000` by default (matching `apps/web/vite.config.ts` proxy).

## Production build

```bash
npm run build
npm start
```

## Environment variables

- `PORT` — HTTP port (default `8000`)
- `DATA_DIR` — Directory where `users.json` and `db_<userId>.sqlite` files are stored (default `./data`). On Render/Railway, mount a persistent disk/volume here so data survives restarts.
- `AUTH_SECRET` — Secret key used to sign session tokens (set a strong random string in production).
- `CORS_ORIGIN` — Allowed frontend origin(s), comma-separated (e.g. `https://your-app.vercel.app`), or `*`.
