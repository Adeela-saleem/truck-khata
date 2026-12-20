import { useCallback, useState } from 'react';
import { useAuth } from './auth';

export interface AdaCustomLabels {
  mt: string;
  dihari: string;
}

const DEFAULT_LABELS: AdaCustomLabels = { mt: '', dihari: '' };

function storageKey(userId?: string | null) {
  return userId ? `truckkhata.adaLabels:${userId}` : 'truckkhata.adaLabels';
}

export function loadAdaLabels(userId?: string | null): AdaCustomLabels {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return DEFAULT_LABELS;
    const parsed = JSON.parse(raw) as Partial<AdaCustomLabels>;
    return {
      mt: typeof parsed.mt === 'string' ? parsed.mt : '',
      dihari: typeof parsed.dihari === 'string' ? parsed.dihari : '',
    };
  } catch {
    return DEFAULT_LABELS;
  }
}

export function useAdaLabels() {
  const { user } = useAuth();
  const key = storageKey(user?.id);
  const [labels, setLabelsState] = useState<AdaCustomLabels>(() => loadAdaLabels(user?.id));

  const saveLabels = useCallback((next: AdaCustomLabels) => {
    const cleaned: AdaCustomLabels = { mt: next.mt.trim(), dihari: next.dihari.trim() };
    setLabelsState(cleaned);
    try { localStorage.setItem(key, JSON.stringify(cleaned)); } catch { /* ignore */ }
  }, [key]);

  const resetLabels = useCallback(() => {
    setLabelsState(DEFAULT_LABELS);
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }, [key]);

  return { labels, saveLabels, resetLabels };
}
