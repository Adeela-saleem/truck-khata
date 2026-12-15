# Truck Khata

Urdu and English ledger (khata) for a transport company: Ada Register, brokers and parties,
trips (outward and return as one case), Bill Book, truck insurance and reports, all linked by Case #.

## Repository layout

```
apps/
  web/      React + Vite web app (SQLite in the browser via sql.js + optional backend sync)
  api/      Node.js + Express backend (auth + per-user SQLite sync)
  mobile/   Expo / React Native app (on-device SQLite)
```

Both `web` and `mobile` share the same business logic in `src/core` (database, domain rules, i18n, printing).

## Getting started

### Backend API (optional — enables multi-device sync)

```bash
cd apps/api
npm install
cp .env.example .env
npm run dev        # http://localhost:8000
```

### Web

```bash
cd apps/web
npm install
# Optional: copy .env.example to .env and set VITE_API_URL=http://localhost:8000
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run build      # production build in dist/
```

If `VITE_API_URL` is not set, `apps/web` runs standalone in browser IndexedDB mode.

### Mobile

```bash
cd apps/mobile
npm install
npx expo start
```

See each app's README for details.
