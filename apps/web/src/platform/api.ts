import { AppError } from '../core/db/core';

const TOKEN_KEY = 'tk-token';

export function getApiBase(): string | null {
  const url = import.meta.env.VITE_API_URL?.trim();
  if (url) return url.replace(/\/+$/, '');
  if (import.meta.env.VITE_USE_PROXY === 'true') return '';
  return null;
}

export function isRemoteEnabled(): boolean {
  return getApiBase() !== null;
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string, remember: boolean): void {
  try {
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
    (remember ? sessionStorage : localStorage).removeItem(TOKEN_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getApiBase();
  if (base === null) throw new Error('Remote API is not configured');
  const headers = authHeaders(init?.body ? { 'Content-Type': 'application/json' } : undefined);
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  const data = (await res.json().catch(() => ({}))) as { errorKey?: string } & T;
  if (!res.ok) {
    throw new AppError(data.errorKey || 'errors.unknown');
  }
  return data;
}

export async function apiGetBytes(path: string): Promise<Uint8Array | null> {
  const base = getApiBase();
  if (base === null) return null;
  const res = await fetch(`${base}${path}`, {
    headers: authHeaders(),
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function apiPutBytes(path: string, bytes: Uint8Array, keepalive = false): Promise<void> {
  const base = getApiBase();
  if (base === null) return;
  const res = await fetch(`${base}${path}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
    body: bytes.slice().buffer,
    keepalive,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}
