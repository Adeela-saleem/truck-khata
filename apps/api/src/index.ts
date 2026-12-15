import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';

type Account = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  salt: string;
  hash: string;
  createdAt: string;
};

type PublicAccount = Omit<Account, 'salt' | 'hash'>;

const PORT = Number(process.env.PORT || 8000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const AUTH_SECRET = process.env.AUTH_SECRET || 'dev-truck-khata-secret-change-in-prod';
const CORS_ORIGIN = (process.env.CORS_ORIGIN || '*').trim();

const ITERATIONS = 150_000;
const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'utf8');

if (!process.env.AUTH_SECRET) {
  console.warn('[truck-khata-api] AUTH_SECRET is not set; using development fallback secret.');
}

const strip = ({ salt: _s, hash: _h, ...rest }: Account): PublicAccount => rest;
const normalEmail = (email: string) => email.trim().toLowerCase();

function hashPassword(password: string, salt: Buffer): string {
  return crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256').toString('base64');
}

function verifyPassword(password: string, saltB64: string, hashB64: string): boolean {
  const actual = Buffer.from(hashPassword(password, Buffer.from(saltB64, 'base64')), 'base64');
  const expected = Buffer.from(hashB64, 'base64');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function signToken(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sub?: string; exp?: number };
    if (!parsed.sub || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return parsed.sub;
  } catch {
    return null;
  }
}

let usersQueue: Promise<unknown> = Promise.resolve();

async function ensureDataDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

async function readUsers(): Promise<Account[]> {
  try {
    const raw = await fs.readFile(USERS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Account[]) : [];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
}

async function atomicWrite(targetPath: string, data: string | Buffer) {
  await ensureDataDir();
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, data);
  await fs.rename(tmpPath, targetPath);
}

function withUsersLock<T>(fn: (users: Account[]) => Promise<{ next?: Account[]; result: T }>): Promise<T> {
  const run = usersQueue.then(async () => {
    const users = await readUsers();
    const { next, result } = await fn(users);
    if (next) await atomicWrite(USERS_FILE, JSON.stringify(next, null, 2));
    return result;
  });
  usersQueue = run.catch(() => {});
  return run;
}

function dbPathForUser(userId: string): string {
  const safeId = userId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) throw new Error('Invalid user id');
  return path.join(DATA_DIR, `db_${safeId}.sqlite`);
}

type AuthedRequest = Request & { userId?: string };

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = req.header('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const userId = token ? verifyToken(token) : null;
  if (!userId) {
    res.status(401).json({ errorKey: 'web.auth.errors.wrongLogin', error: 'Unauthorized' });
    return;
  }
  req.userId = userId;
  next();
}

const allowedOrigins = CORS_ORIGIN === '*'
  ? '*'
  : CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);

const app = express();
app.use(cors({
  origin: allowedOrigins === '*' ? true : (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) cb(null, true);
    else cb(new Error('Not allowed by CORS'));
  },
}));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/auth/has-accounts', async (_req, res, next) => {
  try {
    const users = await readUsers();
    res.json({ hasAccounts: users.length > 0 });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/signup', express.json(), async (req, res, next) => {
  try {
    const body = req.body as { name?: string; email?: string; phone?: string; password?: string };
    const name = (body.name ?? '').trim();
    const email = normalEmail(body.email ?? '');
    const phone = (body.phone ?? '').trim() || null;
    const password = body.password ?? '';

    if (!name) { res.status(400).json({ errorKey: 'errors.nameRequired' }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ errorKey: 'web.auth.errors.badEmail' }); return; }
    if (password.length < 6) { res.status(400).json({ errorKey: 'web.auth.errors.shortPassword' }); return; }

    const account = await withUsersLock(async (users) => {
      if (users.some((u) => u.email === email)) return { result: null };
      const salt = crypto.randomBytes(16);
      const created: Account = {
        id: crypto.randomUUID(),
        name,
        email,
        phone,
        salt: salt.toString('base64'),
        hash: hashPassword(password, salt),
        createdAt: new Date().toISOString(),
      };
      return { next: [...users, created], result: created };
    });

    if (!account) {
      res.status(409).json({ errorKey: 'web.auth.errors.emailTaken' });
      return;
    }

    res.status(201).json({ account: strip(account), token: signToken(account.id) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/login', express.json(), async (req, res, next) => {
  try {
    const body = req.body as { email?: string; password?: string };
    const email = normalEmail(body.email ?? '');
    const password = body.password ?? '';
    const users = await readUsers();
    const found = users.find((u) => u.email === email);
    if (!found || !verifyPassword(password, found.salt, found.hash)) {
      res.status(401).json({ errorKey: 'web.auth.errors.wrongLogin' });
      return;
    }
    res.json({ account: strip(found), token: signToken(found.id) });
  } catch (err) {
    next(err);
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const users = await readUsers();
    const found = users.find((u) => u.id === req.userId);
    if (!found) {
      res.status(401).json({ errorKey: 'web.auth.errors.wrongLogin' });
      return;
    }
    res.json({ account: strip(found) });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/auth/me', requireAuth, express.json(), async (req: AuthedRequest, res, next) => {
  try {
    const body = req.body as { name?: string; email?: string; phone?: string };
    const name = (body.name ?? '').trim();
    const email = normalEmail(body.email ?? '');
    const phone = (body.phone ?? '').trim() || null;

    if (!name) { res.status(400).json({ errorKey: 'errors.nameRequired' }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ errorKey: 'web.auth.errors.badEmail' }); return; }

    const outcome = await withUsersLock<'not_found' | 'taken' | PublicAccount>(async (users) => {
      const me = users.find((u) => u.id === req.userId);
      if (!me) return { result: 'not_found' };
      if (users.some((u) => u.email === email && u.id !== req.userId)) return { result: 'taken' };
      const updated: Account = { ...me, name, email, phone };
      const next = users.map((u) => (u.id === req.userId ? updated : u));
      return { next, result: strip(updated) };
    });

    if (outcome === 'not_found') { res.status(401).json({ errorKey: 'web.auth.errors.wrongLogin' }); return; }
    if (outcome === 'taken') { res.status(409).json({ errorKey: 'web.auth.errors.emailTaken' }); return; }
    res.json({ account: outcome });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/password', requireAuth, express.json(), async (req: AuthedRequest, res, next) => {
  try {
    const body = req.body as { current?: string; next?: string };
    const current = body.current ?? '';
    const nextPassword = body.next ?? '';
    if (nextPassword.length < 6) {
      res.status(400).json({ errorKey: 'web.auth.errors.shortPassword' });
      return;
    }

    const ok = await withUsersLock(async (users) => {
      const me = users.find((u) => u.id === req.userId);
      if (!me || !verifyPassword(current, me.salt, me.hash)) return { result: false };
      const salt = crypto.randomBytes(16);
      const hash = hashPassword(nextPassword, salt);
      const next = users.map((u) => (u.id === req.userId ? { ...u, salt: salt.toString('base64'), hash } : u));
      return { next, result: true };
    });

    if (!ok) {
      res.status(400).json({ errorKey: 'web.auth.errors.wrongPassword' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.get('/api/db', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const filePath = dbPathForUser(req.userId!);
    const bytes = await fs.readFile(filePath);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    next(err);
  }
});

app.put(
  '/api/db',
  requireAuth,
  express.raw({ type: 'application/octet-stream', limit: '50mb' }),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < SQLITE_HEADER.length || !body.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)) {
        res.status(400).json({ error: 'Invalid SQLite database payload' });
        return;
      }
      const filePath = dbPathForUser(req.userId!);
      await atomicWrite(filePath, body);
      res.json({ ok: true, bytes: body.length });
    } catch (err) {
      next(err);
    }
  },
);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[truck-khata-api]', err);
  res.status(500).json({ errorKey: 'errors.unknown', error: 'Internal server error' });
});

ensureDataDir()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`[truck-khata-api] listening on http://localhost:${PORT} (data: ${DATA_DIR})`);
    });
  })
  .catch((err) => {
    console.error('[truck-khata-api] failed to start:', err);
    process.exit(1);
  });
