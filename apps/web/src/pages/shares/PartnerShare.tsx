import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Check, FileBarChart2, HandCoins, Pencil, Plus, Trash2, TrendingUp, Users, X } from 'lucide-react';
import { monthRange, parseISODate, today } from '../../core/domain/dates';
import { referenceKey } from '../../core/domain/keys';
import { formatPKR, parseMoney } from '../../core/domain/money';
import type { PrintDocument } from '../../core/print/html';
import { listBills } from '../../core/repo/bills';
import { listCycles } from '../../core/repo/cases';
import { listInsurance } from '../../core/repo/insurance';
import { buildReport, type CustomMonthlyCost, type ReportResult } from '../../core/repo/reports';
import {
  addPartnerPayment,
  addPartnerProfitShare,
  createPartnerLedger,
  deletePartnerEntry,
  deletePartnerLedger,
  getPartnerLedgerSummary,
  listPartnerLedgers,
  updatePartnerEntry,
  type PartnerEntryWithBalance,
  type PartnerLedgerSummary,
} from '../../core/repo/shares';
import { useAuth } from '../../app/auth';
import { useApp, useData } from '../../app/context';
import { useDialog } from '../../app/dialog';
import { Btn, Money } from '../../ui/bits';
import { Page } from '../../ui/Page';
import { PrintButton } from '../../ui/record';

const box = 'h-10 rounded-[10px] border border-line bg-surface px-3 text-[13px] text-content outline-none focus:border-brand';
const cellBox = 'h-8 rounded-lg border border-line bg-surface px-2 text-[12px] text-content outline-none focus:border-brand';

type SplitRow = { id: string; name: string; pct: string };

/**
 * Helper convention (zero DB schema changes needed!):
 * In the single unified ledger per vehicle:
 *   - profit_share period_label = "<PartnerName> | <PeriodLabel>"
 *   - payment      period_label = "<PartnerName> | Payment"
 */
function parseEntryPartner(entry: { period_label: string | null }): { partner: string; label: string } {
  const raw = (entry.period_label ?? '').trim();
  if (raw.includes(' | ')) {
    const [p, ...rest] = raw.split(' | ');
    return { partner: p.trim(), label: rest.join(' | ').trim() };
  }
  return { partner: '', label: raw };
}

function loadSavedCosts(userId: string | undefined, month: string, count: number, vehicle: string): CustomMonthlyCost[] {
  try {
    const key = `truckkhata:monthlyCosts:${userId ?? 'local'}:${month || 'all'}${count > 1 ? `:${count}m` : ''}:${referenceKey(vehicle) || 'all'}`;
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { id: string; key?: CustomMonthlyCost['key']; label: string; amount: string }[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((r) => {
      const txt = String(r.amount ?? '').trim();
      if (!txt) return { id: r.id, key: r.key, label: r.label, amount: null, empty: true };
      const v = parseMoney(txt);
      return { id: r.id, key: r.key, label: r.label, amount: v ?? 0, empty: v === null };
    });
  } catch {
    return [];
  }
}

const DEFAULT_SPLITS: SplitRow[] = [
  { id: 'p1', name: 'Partner 1', pct: '50' },
  { id: 'p2', name: 'Partner 2', pct: '50' },
];

function splitsStorageKey(userId: string | undefined, vehicle: string): string {
  return `truckkhata:partnerSplits:${userId ?? 'local'}:${referenceKey(vehicle) || 'all'}`;
}

function loadSavedSplits(userId: string | undefined, vehicle: string): SplitRow[] | null {
  try {
    const raw = localStorage.getItem(splitsStorageKey(userId, vehicle));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SplitRow[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed
      .filter((r) => r && typeof r.name === 'string')
      .map((r, i) => ({ id: r.id || `p${i + 1}`, name: r.name, pct: String(r.pct ?? '0') }));
  } catch {
    return null;
  }
}

function saveSplits(userId: string | undefined, vehicle: string, rows: SplitRow[]): void {
  try {
    localStorage.setItem(splitsStorageKey(userId, vehicle), JSON.stringify(rows));
  } catch { /* ignore quota errors */ }
}

/** Fallback: restore the partner names & % from the latest profit_share period in this vehicle's own ledger! */
function deriveSplitsFromEntries(entries: PartnerEntryWithBalance[] | undefined): SplitRow[] | null {
  if (!entries || entries.length === 0) return null;
  const profitRows = entries.filter((e) => e.kind === 'profit_share');
  if (profitRows.length === 0) return null;
  const last = profitRows[profitRows.length - 1];
  const lastPeriod = parseEntryPartner(last).label.toLowerCase();
  const group = profitRows.filter((e) => parseEntryPartner(e).label.toLowerCase() === lastPeriod);
  const byPartner = new Map<string, SplitRow>();
  for (const e of group) {
    const name = parseEntryPartner(e).partner.trim();
    if (!name) continue;
    byPartner.set(name.toLowerCase(), {
      id: `hist-${name.toLowerCase().replace(/\s+/g, '-')}`,
      name,
      pct: String(e.split_pct),
    });
  }
  const result = [...byPartner.values()];
  return result.length > 0 ? result : null;
}

export default function PartnerShare() {
  const { db } = useApp();
  const { user } = useAuth();
  const { confirm, toast } = useDialog();
  const location = useLocation();
  const prefill = (location.state as { vehicle?: string; month?: string; monthCount?: number } | null) ?? null;

  const [rev, setRev] = useState(0);
  const bump = () => setRev((x) => x + 1);
  const [posting, setPosting] = useState(false);

  const { data: ledgers } = useData((d) => listPartnerLedgers(d), [rev]);
  const [selectedId, setSelectedId] = useState<string>('');

  const { data: knownVehicles } = useData(async (d) => {
    const [cycles, ins, bills] = await Promise.all([listCycles(d, {}), listInsurance(d), listBills(d, {})]);
    const set = new Set<string>();
    for (const v of [...cycles.map((c) => c.vehicle), ...ins.map((i) => i.vehicle), ...bills.map((b) => b.vehicle)]) {
      if (v && v.trim()) set.add(v.trim().toUpperCase());
    }
    return [...set].sort();
  }, []);

  // Report period filters
  const [periodMonth, setPeriodMonth] = useState(prefill?.month ?? today().slice(0, 7));
  const [periodCount, setPeriodCount] = useState(prefill?.monthCount ?? 1);
  const [periodVehicle, setPeriodVehicle] = useState(prefill?.vehicle ?? '');
  const hasVehicle = Boolean(periodVehicle.trim());
  const [profitOverride, setProfitOverride] = useState('');
  const [profitNotes, setProfitNotes] = useState('');

  // ONE unified ledger per vehicle!
  const activeLedger = useMemo(() => {
    const all = ledgers ?? [];
    if (hasVehicle) {
      const target = referenceKey(periodVehicle);
      return all.find((l) => referenceKey(l.vehicle) === target) ?? null;
    }
    return all.find((l) => l.id === selectedId) ?? all[0] ?? null;
  }, [ledgers, hasVehicle, periodVehicle, selectedId]);

  useEffect(() => {
    if (activeLedger && activeLedger.id !== selectedId) {
      setSelectedId(activeLedger.id);
    }
  }, [activeLedger, selectedId]);

  const { data: summary } = useData<PartnerLedgerSummary | null>(
    (d) => (activeLedger ? getPartnerLedgerSummary(d, activeLedger.id) : Promise.resolve(null)),
    [activeLedger?.id, rev],
  );

  // Multi-partner split calculator (saved & restored independently PER VEHICLE!)
  const vehicleSplitKey = `${user?.id ?? 'local'}:${referenceKey(periodVehicle) || 'all'}`;
  const loadedSplitKeyRef = useRef<string>('');
  const [splits, setSplits] = useState<SplitRow[]>(() => loadSavedSplits(user?.id, prefill?.vehicle ?? '') ?? DEFAULT_SPLITS);

  // When switching vehicle (or on first load), load that vehicle's own saved splits —
  // or fall back to its own latest ledger history (so switching between V# 1360 & V# 7545 never overlaps!).
  useEffect(() => {
    const local = loadSavedSplits(user?.id, periodVehicle);
    if (local && local.length > 0) {
      loadedSplitKeyRef.current = vehicleSplitKey;
      setSplits(local);
      return;
    }
    // Only apply summary fallback once summary actually belongs to the active vehicle!
    const summaryMatchesVehicle = hasVehicle
      ? Boolean(summary && referenceKey(summary.ledger.vehicle) === referenceKey(periodVehicle))
      : Boolean(summary);
    if (summaryMatchesVehicle && summary) {
      const fromHistory = deriveSplitsFromEntries(summary.entries);
      if (fromHistory && fromHistory.length > 0) {
        loadedSplitKeyRef.current = vehicleSplitKey;
        setSplits(fromHistory);
        saveSplits(user?.id, periodVehicle, fromHistory);
        return;
      }
    }
    // No saved splits and no ledger history for this vehicle yet (or still waiting on ledgers)
    if (ledgers !== undefined && (!hasVehicle || !activeLedger || summaryMatchesVehicle)) {
      loadedSplitKeyRef.current = vehicleSplitKey;
      setSplits(DEFAULT_SPLITS);
    }
  }, [vehicleSplitKey, user?.id, periodVehicle, hasVehicle, activeLedger, summary, ledgers]);

  // Persist edits immediately for the CURRENT vehicle only (guarded so vehicle switches never overwrite!)
  useEffect(() => {
    if (loadedSplitKeyRef.current !== vehicleSplitKey) return;
    saveSplits(user?.id, periodVehicle, splits);
  }, [splits, vehicleSplitKey, user?.id, periodVehicle]);

  const rebalanceEvenly = (rows: SplitRow[]): SplitRow[] => {
    const n = rows.length;
    if (n === 0) return rows;
    const base = Math.floor(100 / n);
    let rem = 100 - base * n;
    return rows.map((r) => {
      const share = base + (rem > 0 ? 1 : 0);
      if (rem > 0) rem -= 1;
      return { ...r, pct: String(share) };
    });
  };

  const setPresetSplit = (preset: '50-50' | '100' | '50-35-15') => {
    if (preset === '50-50') {
      setSplits([
        { id: 'p1', name: 'Partner 1', pct: '50' },
        { id: 'p2', name: 'Partner 2', pct: '50' },
      ]);
    } else if (preset === '100') {
      setSplits((prev) => [{ id: prev[0]?.id || 'p1', name: prev[0]?.name || 'Partner 1', pct: '100' }]);
    } else {
      setSplits([
        { id: 'p1', name: 'Partner 1', pct: '50' },
        { id: 'p2', name: 'Partner 2', pct: '35' },
        { id: 'p3', name: 'Partner 3', pct: '15' },
      ]);
    }
  };
  const addSplitRow = () => setSplits((prev) => rebalanceEvenly([...prev, { id: `p-${Date.now()}`, name: `Partner ${prev.length + 1}`, pct: '0' }]));
  const updateSplit = (id: string, patch: Partial<Pick<SplitRow, 'name' | 'pct'>>) => setSplits((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const removeSplit = (id: string) => setSplits((prev) => (prev.length > 1 ? rebalanceEvenly(prev.filter((s) => s.id !== id)) : prev));

  // Period date range
  const safeCount = Math.max(1, Math.min(24, Math.floor(periodCount || 1)));
  const startMonth = useMemo(() => {
    if (!periodMonth) return '';
    const [y, m] = periodMonth.split('-').map(Number);
    const d = new Date(y, (m - 1) - (safeCount - 1), 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }, [periodMonth, safeCount]);

  const periodRange = useMemo(() => {
    if (!periodMonth) return { from: null, to: null };
    return { from: monthRange(`${startMonth}-01`).from, to: monthRange(`${periodMonth}-01`).to };
  }, [startMonth, periodMonth]);

  const periodLabel = useMemo(() => {
    if (!periodMonth) return 'All';
    const endShort = parseISODate(`${periodMonth}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
    if (safeCount === 1) return `${endShort} (1 mo)`;
    const startShort = parseISODate(`${startMonth}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
    return `${startShort} – ${endShort} (${safeCount} mo)`;
  }, [periodMonth, startMonth, safeCount]);

  // Live full Monthly Vehicle Report
  const { data: liveReport } = useData<ReportResult>(async (d) => {
    const manualCostRows = loadSavedCosts(user?.id, periodMonth, safeCount, periodVehicle);
    return buildReport(d, 'vehicle', {
      range: periodRange,
      vehicle: periodVehicle.trim() || undefined,
      manualCostRows,
    });
  }, [periodRange.from, periodRange.to, periodVehicle, safeCount, periodMonth, user?.id, rev]);

  const grossProfit = liveReport?.totals.find((x) => x.label === 'report.grossProfit')?.value ?? 0;
  const monthlyCosts = useMemo(() => (liveReport ? liveReport.totals.filter((x) => x.cost || x.label === '') : []), [liveReport]);
  const bachatValue = liveReport?.totals.find((x) => x.label === 'report.bachat')?.value;
  const autoNetProfit = bachatValue !== undefined ? bachatValue : grossProfit;
  const activeNetProfit = profitOverride.trim() !== '' ? (parseMoney(profitOverride) ?? 0) : autoNetProfit;
  const totalPct = splits.reduce((s, r) => s + (Number(r.pct) || 0), 0);

  // Partner names for payment & PDF dropdowns:
  // Active split partners + unsettled former partners (settled former partners stay in History only!)
  const partnerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of splits) {
      const n = s.name.trim();
      if (n) map.set(n.toLowerCase(), n);
    }
    for (const e of summary?.entries ?? []) {
      const p = parseEntryPartner(e).partner;
      if (!p) continue;
      const key = p.trim().toLowerCase();
      if (!map.has(key)) map.set(key, p.trim());
    }
    // Filter out former partners whose balance is already settled (Rs 0)
    const activeSet = new Set(splits.map((s) => s.name.trim().toLowerCase()).filter(Boolean));
    const balMap = new Map<string, number>();
    for (const e of summary?.entries ?? []) {
      const p = parseEntryPartner(e).partner;
      if (!p) continue;
      const key = p.trim().toLowerCase();
      balMap.set(key, (balMap.get(key) ?? 0) + e.share_amount - e.paid_amount);
    }
    return [...map.entries()]
      .filter(([key]) => activeSet.has(key) || (balMap.get(key) ?? 0) !== 0)
      .map(([, name]) => name);
  }, [splits, summary?.entries]);

  // Payment form with partner dropdown
  const [payPartner, setPayPartner] = useState('');
  const [payDate, setPayDate] = useState(today());
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');
  useEffect(() => {
    if (partnerNames.length === 0) return;
    if (!payPartner || !partnerNames.some((n) => n.toLowerCase() === payPartner.toLowerCase())) {
      setPayPartner(partnerNames[0]);
    }
  }, [partnerNames, payPartner]);

  // Per-partner PDF filter
  const [pdfPartner, setPdfPartner] = useState('__ALL__');

  // Former unsettled partners panel (collapsed by default — opens only when clicked!)
  const [showFormer, setShowFormer] = useState(false);

  // Inline editing state for Ongoing Ledger History
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState({ date: '', label: '', net: '', pct: '', share: '', paid: '', notes: '' });

  const startEdit = (e: PartnerEntryWithBalance) => {
    setEditingId(e.id);
    setEditDraft({
      date: e.entry_date,
      label: e.period_label ?? '',
      net: String(e.net_profit / 100),
      pct: String(e.split_pct),
      share: String(e.share_amount / 100),
      paid: String(e.paid_amount / 100),
      notes: e.notes ?? '',
    });
  };

  const saveEdit = async (e: PartnerEntryWithBalance) => {
    const net = parseMoney(editDraft.net) ?? 0;
    const pct = Math.max(0, Math.min(100, Math.round(Number(editDraft.pct) || 0)));
    const share = editDraft.share.trim() ? (parseMoney(editDraft.share) ?? 0) : 0;
    const paid = editDraft.paid.trim() ? (parseMoney(editDraft.paid) ?? 0) : 0;
    await updatePartnerEntry(db, e.id, {
      entryDate: editDraft.date || e.entry_date,
      periodLabel: editDraft.label,
      netProfit: net,
      splitPct: pct,
      shareAmount: share,
      paidAmount: paid,
      notes: editDraft.notes,
    });
    setEditingId(null);
    toast.success('Entry updated');
    bump();
  };

  // Ensure ONE unified ledger exists for the current vehicle (or selected general ledger)
  const ensureUnifiedLedger = async () => {
    const all = await listPartnerLedgers(db);
    if (hasVehicle) {
      const target = referenceKey(periodVehicle);
      const existing = all.find((l) => referenceKey(l.vehicle) === target);
      if (existing) return existing;
      return createPartnerLedger(db, {
        name: `V# ${periodVehicle.trim().toUpperCase()}`,
        vehicle: periodVehicle.trim().toUpperCase(),
        defaultSplit: 50,
        openingBalance: 0,
      });
    }
    if (activeLedger) return activeLedger;
    return createPartnerLedger(db, {
      name: 'General Partner Ledger',
      vehicle: undefined,
      defaultSplit: 50,
      openingBalance: 0,
    });
  };

  // Post all multi-partner splits into the ONE unified ledger (prevents duplicates!)
  const handlePostAllSplits = async () => {
    if (posting) return;
    const valid = splits.filter((s) => s.name.trim() && (Number(s.pct) || 0) > 0);
    if (valid.length === 0) { toast.error('Add at least one partner with % > 0'); return; }

    setPosting(true);
    try {
      const ledger = await ensureUnifiedLedger();
      const existingSummary = await getPartnerLedgerSummary(db, ledger.id);
      const samePeriodEntries = (existingSummary?.entries ?? []).filter((e) => {
        if (e.kind !== 'profit_share') return false;
        const parsed = parseEntryPartner(e);
        return parsed.label.toLowerCase() === periodLabel.trim().toLowerCase()
          || (e.period_label ?? '').trim().toLowerCase() === periodLabel.trim().toLowerCase();
      });

      if (samePeriodEntries.length > 0) {
        const ok = await confirm(
          'Period already posted',
          `Profit for ${periodLabel} is already in this ledger (${samePeriodEntries.length} row(s)). Replace those entries with the new split instead of creating duplicates?`,
          'Replace',
          'primary',
        );
        if (!ok) return;
        for (const old of samePeriodEntries) {
          await deletePartnerEntry(db, old.id);
        }
      }

      for (const s of valid) {
        const partnerName = s.name.trim();
        await addPartnerProfitShare(db, {
          ledgerId: ledger.id,
          entryDate: today(),
          periodLabel: `${partnerName} | ${periodLabel}`,
          netProfit: activeNetProfit,
          splitPct: Math.max(0, Math.min(100, Math.round(Number(s.pct) || 0))),
          notes: profitNotes || `${valid.map((x) => `${x.name} ${x.pct}%`).join(' / ')}`,
        });
      }

      setSelectedId(ledger.id);
      setProfitOverride('');
      setProfitNotes('');
      toast.success(
        samePeriodEntries.length > 0
          ? `Replaced ${periodLabel} split cleanly (no duplicates)`
          : `Posted ${valid.length} partner share(s) for ${periodLabel}`,
      );
      bump();
    } finally {
      setPosting(false);
    }
  };

  // Record payment to selected partner inside the ONE unified vehicle ledger
  const handleAddPayment = async () => {
    const amt = parseMoney(payAmount);
    if (!amt || amt <= 0) { toast.error('Enter a valid payment amount'); return; }
    const ledger = await ensureUnifiedLedger();
    const validSelected = partnerNames.find((n) => n.toLowerCase() === payPartner.trim().toLowerCase());
    const who = (validSelected || partnerNames[0] || '').trim();
    if (!who) { toast.error('Add a partner name first'); return; }
    const fullNote = [payNotes.trim(), `Paid to: ${who}`].filter(Boolean).join(' · ');
    await addPartnerPayment(db, {
      ledgerId: ledger.id,
      entryDate: payDate,
      paidAmount: amt,
      notes: fullNote,
    });
    // Store partner prefix cleanly on period_label so per-partner history filters cleanly
    const latest = await getPartnerLedgerSummary(db, ledger.id);
    const added = latest?.entries[latest.entries.length - 1];
    if (added) {
      await updatePartnerEntry(db, added.id, {
        entryDate: added.entry_date,
        periodLabel: `${who} | Payment`,
        netProfit: 0,
        splitPct: 0,
        shareAmount: 0,
        paidAmount: added.paid_amount,
        notes: payNotes.trim() || null,
      });
    }
    setSelectedId(ledger.id);
    setPayAmount('');
    setPayNotes('');
    toast.success(`Payment to ${who} recorded`);
    bump();
  };

  const activePartnerKeySet = useMemo(
    () => new Set(splits.map((s) => s.name.trim().toLowerCase()).filter(Boolean)),
    [splits],
  );

  // Per-partner breakdown totals (computed live from the single unified ledger!)
  // Tracks fresh account cycle: if a partner settled to Rs 0 and is later re-added,
  // their card starts fresh from the new entries after settlement (past rows stay in history).
  const allPartnerTotals = useMemo(() => {
    const map = new Map<string, { name: string; share: number; paid: number; remaining: number; isActive: boolean }>();
    for (const e of summary?.entries ?? []) {
      const { partner } = parseEntryPartner(e);
      if (!partner) continue;
      const key = partner.trim().toLowerCase();
      const cur = map.get(key) ?? {
        name: partner.trim(),
        share: 0,
        paid: 0,
        remaining: 0,
        isActive: activePartnerKeySet.has(key),
      };
      // If previous account was fully settled (remaining === 0) and a new entry arrives,
      // start the active account totals fresh while keeping old rows intact in history.
      if (cur.remaining === 0 && (cur.share > 0 || cur.paid > 0)) {
        cur.share = 0;
        cur.paid = 0;
      }
      cur.name = partner.trim();
      cur.share += e.share_amount;
      cur.paid += e.paid_amount;
      cur.remaining = cur.share - cur.paid;
      cur.isActive = activePartnerKeySet.has(key);
      map.set(key, cur);
    }
    return [...map.values()];
  }, [summary?.entries, activePartnerKeySet]);

  // Former partners who left the active split but still have an unsettled balance (reminder in Distribution box!)
  const unsettledFormerPartners = useMemo(
    () => allPartnerTotals.filter((p) => !p.isActive && p.remaining !== 0),
    [allPartnerTotals],
  );

  // Quick lookup for live ledger stats by partner name
  const partnerStatsMap = useMemo(() => {
    const m = new Map<string, { share: number; paid: number; remaining: number }>();
    for (const t of allPartnerTotals) {
      m.set(t.name.trim().toLowerCase(), { share: t.share, paid: t.paid, remaining: t.remaining });
    }
    return m;
  }, [allPartnerTotals]);

  const currentPeriodPosted = useMemo(() => {
    const target = periodLabel.trim().toLowerCase();
    return (summary?.entries ?? []).some((e) => {
      if (e.kind !== 'profit_share') return false;
      const parsed = parseEntryPartner(e);
      return parsed.label.toLowerCase() === target || (e.period_label ?? '').trim().toLowerCase() === target;
    });
  }, [summary?.entries, periodLabel]);

  // Per-partner running balance for each row in the unified ledger (prevents partner overlap!)
  const entriesWithPartnerBalance = useMemo(() => {
    const runningByPartner = new Map<string, number>();
    return (summary?.entries ?? []).map((e) => {
      const { partner } = parseEntryPartner(e);
      const key = (partner || '__legacy__').trim().toLowerCase();
      const prev = runningByPartner.get(key) ?? 0;
      const next = prev + e.share_amount - e.paid_amount;
      runningByPartner.set(key, next);
      return { ...e, partner_running_balance: next };
    });
  }, [summary?.entries]);

  // Clean plain PKR number formatter for crisp tabular PDF columns (no repeating "Rs " clutter)
  const pdfNum = (paisa: number): string => {
    const abs = Math.abs(paisa);
    const frac = abs % 100;
    const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${paisa < 0 ? '-' : ''}${whole}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`;
  };

  // Build Standard Executive Partner Share PDF (all active partners OR single selected partner)
  const buildPdfFor = (targetPartner: string): PrintDocument => {
    const isSingle = targetPartner !== '__ALL__';
    const l = summary?.ledger;
    const repCols = liveReport?.columns ?? [];
    const repRows = (liveReport?.rows ?? []).map((row) => repCols.map((c) => {
      const val = row[c.key];
      if (c.type === 'money') return pdfNum(Number(val ?? 0));
      if (c.key === 'weight' && typeof val === 'string') return val.replace(/\s*\/\s*/g, ' / ');
      return val === null || val === undefined || val === '' ? '—' : String(val);
    }));
    const repNum = repCols.flatMap((c, i) => (c.type === 'money' ? [i] : []));
    const repBold = repCols.flatMap((c, i) => (c.key === 'profit' ? [i] : []));
    const repNowrap = repCols.flatMap((c, i) => (c.type === 'date' || c.key === 'vehicle' || c.key === 'profit' ? [i] : []));

    const activeSplitsForPdf = isSingle
      ? splits.filter((s) => s.name.trim().toLowerCase() === targetPartner.trim().toLowerCase())
      : splits.filter((s) => s.name.trim() !== '');
    const splitRows = activeSplitsForPdf.map((s) => {
      const pct = Number(s.pct) || 0;
      const shareAmt = Math.round((activeNetProfit * pct) / 100);
      return [s.name.trim(), `${pct}%`, pdfNum(shareAmt)];
    });

    const filtered = (summary?.entries ?? []).filter((e) => {
      const pKey = parseEntryPartner(e).partner.trim().toLowerCase();
      if (isSingle) return pKey === targetPartner.trim().toLowerCase();
      return pKey !== '' && activePartnerKeySet.has(pKey);
    });

    const runningByPartner = new Map<string, number>();
    let sumShare = 0;
    let sumPaid = 0;
    const ledgerRows = filtered.map((e) => {
      const parsed = parseEntryPartner(e);
      const pKey = (parsed.partner || '__legacy__').trim().toLowerCase();
      const prevRun = runningByPartner.get(pKey) ?? 0;
      const nextRun = prevRun + e.share_amount - e.paid_amount;
      runningByPartner.set(pKey, nextRun);
      sumShare += e.share_amount;
      sumPaid += e.paid_amount;
      return [
        e.entry_date,
        parsed.partner || '—',
        e.kind === 'payment' ? 'Payment Paid' : (parsed.label || 'Profit Share'),
        e.kind === 'payment' ? '—' : pdfNum(e.net_profit),
        e.kind === 'payment' ? '—' : `${e.split_pct}%`,
        e.share_amount ? pdfNum(e.share_amount) : '—',
        e.paid_amount ? pdfNum(e.paid_amount) : '—',
        pdfNum(nextRun),
        e.notes ?? '—',
      ];
    });
    const opening = isSingle ? 0 : (hasVehicle || l?.vehicle ? 0 : (l?.opening_balance ?? 0));
    const finalBalance = opening + sumShare - sumPaid;

    const totalMonthlyCosts = monthlyCosts.reduce((sum, c) => sum + Math.abs(c.value), 0);
    const settlementTotals: [string, string][] = [
      ['Trips Net Profit', formatPKR(grossProfit)],
      ...(totalMonthlyCosts > 0 ? [['Monthly Costs', `−${formatPKR(totalMonthlyCosts)}`] as [string, string]] : []),
      ['Net Profit (For Split)', formatPKR(activeNetProfit)],
      ['Total Share', formatPKR(sumShare)],
      ['Total Paid', formatPKR(sumPaid)],
      ['Remaining Balance', formatPKR(finalBalance)],
    ];

    const kpiCards = [
      {
        label: 'Net Profit (For Split)',
        value: formatPKR(activeNetProfit),
        sub: totalMonthlyCosts > 0 ? `After ${formatPKR(totalMonthlyCosts)} costs` : `${(liveReport?.rows ?? []).length} trip(s) in period`,
        tone: activeNetProfit >= 0 ? 'profit' as const : 'due' as const,
      },
      {
        label: isSingle ? `${targetPartner} Share` : 'Total Share Posted',
        value: formatPKR(sumShare > 0 ? sumShare : activeNetProfit),
        sub: sumShare > 0 ? 'Posted to ledger' : 'Live period split',
        tone: 'neutral' as const,
      },
      {
        label: 'Total Paid',
        value: formatPKR(sumPaid),
        sub: isSingle ? `Paid to ${targetPartner}` : 'Active partners paid',
        tone: 'paid' as const,
      },
      {
        label: 'Remaining Balance',
        value: formatPKR(finalBalance),
        sub: finalBalance > 0 ? 'Payable balance' : (finalBalance < 0 ? 'Advance / Overpaid' : 'Fully settled'),
        tone: finalBalance > 0 ? 'due' as const : 'profit' as const,
      },
    ];

    const sections: PrintDocument['sections'] = [
      { type: 'kpi', cards: kpiCards },
      {
        type: 'table',
        title: `1. Trip Summary`,
        head: repCols.map((c) => c.text ?? c.key),
        rows: repRows.length ? repRows : [repCols.map((_, i) => (i === 0 ? 'No trips recorded in this period' : '—'))],
        numeric: repNum,
        bold: repBold,
        nowrap: repNowrap,
      },
      {
        type: 'table',
        title: `2. Partner Profit Distribution`,
        head: ['Partner', 'Share %', 'Period Share (Rs)'],
        rows: splitRows.length ? splitRows : [['—', '—', '0']],
        numeric: [1, 2],
        bold: [2],
        foot: ['Total Net Profit', `${activeSplitsForPdf.reduce((a, b) => a + (Number(b.pct) || 0), 0)}%`, pdfNum(activeNetProfit)],
      },
      {
        type: 'table',
        title: isSingle ? `3. Ledger Statement — ${targetPartner}` : '3. Ongoing Ledger History',
        head: ['Date', 'Partner', 'Period / Entry', 'Net Profit', 'Split', 'Share (+)', 'Paid (−)', 'Remaining', 'Notes'],
        rows: ledgerRows.length ? ledgerRows : [['—', isSingle ? targetPartner : '—', 'No entries posted yet', '—', '—', '—', '—', '0', '—']],
        numeric: [3, 4, 5, 6, 7],
        bold: [7],
        nowrap: [0, 5, 6, 7],
      },
      {
        type: 'totals',
        title: isSingle ? `4. Final Settlement — ${targetPartner}` : '4. Final Settlement',
        compact: true,
        firstBold: true,
        totals: settlementTotals,
        note: 'All figures are in Pakistani Rupees (PKR).\nRemaining Balance = Total Share − Total Paid.\nMonthly costs are deducted before partner profit distribution.',
      },
    ];

    return {
      title: isSingle ? `Partner Statement — ${targetPartner}` : 'Partner Profit & Ledger Statement',
      aside: (periodVehicle || l?.vehicle) ? `V# ${periodVehicle || l?.vehicle}` : undefined,
      subtitle: [periodLabel, isSingle ? `Partner: ${targetPartner}` : 'Active Partners Only'].filter(Boolean).join('  •  '),
      landscape: true,
      sections,
    };
  };

  const reportCols = liveReport?.columns ?? [];
  const reportRows = liveReport?.rows ?? [];

  return (
    <Page
      title="Partner Share"
      subtitle="Unified vehicle profit split & ongoing multi-year ledger"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <select className={`${box} h-10`} value={pdfPartner} onChange={(e) => setPdfPartner(e.target.value)} aria-label="PDF partner filter">
            <option value="__ALL__">PDF: All Partners</option>
            {partnerNames.map((n) => <option key={n} value={n}>PDF: {n}</option>)}
          </select>
          <PrintButton build={() => buildPdfFor(pdfPartner)} label="Download PDF" />
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        {/* 1. LIVE REPORT DATA (Vehicle Dropdown shows ALL vehicles!) */}
        <section className="card overflow-hidden">
          <div className="px-5 py-4 border-b border-line flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold text-[15px] text-content">
              <FileBarChart2 size={18} /> Report Data (Auto-Loaded)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[12px] text-content-muted">
                Month
                <input type="month" className={`${box} h-9`} value={periodMonth} onChange={(e) => setPeriodMonth(e.target.value)} />
              </label>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-content-muted">
                Months
                <input type="number" min={1} max={24} className={`${box} h-9 w-16 text-center`} value={periodCount} onChange={(e) => setPeriodCount(Math.max(1, Math.min(24, Number(e.target.value) || 1)))} />
              </label>
              <label className="inline-flex items-center gap-1.5 text-[12px] text-content-muted">
                Vehicle
                <select className={`${box} h-9 min-w-[140px]`} value={periodVehicle} onChange={(e) => setPeriodVehicle(e.target.value)}>
                  <option value="">All vehicles</option>
                  {(knownVehicles ?? []).map((v) => <option key={v} value={v}>V# {v}</option>)}
                </select>
              </label>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead className="bg-surface-2 text-content-muted text-[11px] uppercase tracking-wide">
                <tr>
                  {reportCols.map((c) => (
                    <th key={c.key} className={`px-3 py-2.5 font-semibold whitespace-nowrap ${c.type === 'money' ? 'text-end' : 'text-start'}`}>
                      {c.text ?? c.key}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {reportRows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, reportCols.length)} className="px-4 py-6 text-center text-content-muted">
                      No trips found for {periodLabel}{hasVehicle ? ` · V# ${periodVehicle}` : ''}.
                    </td>
                  </tr>
                ) : reportRows.map((row, idx) => (
                  <tr key={idx} className="border-t border-line/60 hover:bg-surface-2/40">
                    {reportCols.map((c) => {
                      const val = row[c.key];
                      const display = c.type === 'money'
                        ? formatPKR(Number(val ?? 0))
                        : (val === null || val === undefined || val === '' ? '—' : String(val));
                      return (
                        <td key={c.key} className={`px-3 py-2 whitespace-nowrap ${c.type === 'money' ? 'text-end tabular-nums' : ''} ${c.key === 'profit' ? 'font-semibold text-content' : ''}`}>
                          {display}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-3.5 bg-surface-2/70 border-t border-line flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-content-muted">Period: <strong className="text-content">{periodLabel}</strong></span>
              <span className="text-content-muted">Trips Profit: <strong className="text-content">{formatPKR(grossProfit)}</strong></span>
              {monthlyCosts.length > 0 && (
                <span className="text-content-muted">
                  Monthly Costs: <strong className="text-content">{formatPKR(monthlyCosts.reduce((s, c) => s + Math.abs(c.value), 0))}</strong>
                </span>
              )}
            </div>
            <div className="text-[15px] font-semibold text-content">
              Net Profit for Split: <Money value={activeNetProfit} tone={activeNetProfit < 0 ? 'bad' : 'good'} className="ms-1 text-[17px]" />
            </div>
          </div>
        </section>

        {/* 2. MULTI-PARTNER PROFIT SPLIT */}
        <section className="card p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[15px] text-content">
              <Users size={18} /> Profit Distribution ({periodLabel}{hasVehicle ? ` · V# ${periodVehicle}` : ''})
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => setPresetSplit('50-50')} className="px-3 py-1.5 rounded-lg border border-line bg-surface-2 hover:bg-brand hover:text-black text-[12px] font-medium transition-colors">50 / 50</button>
              <button type="button" onClick={() => setPresetSplit('50-35-15')} className="px-3 py-1.5 rounded-lg border border-line bg-surface-2 hover:bg-brand hover:text-black text-[12px] font-medium transition-colors">50 / 35 / 15</button>
              <button type="button" onClick={() => setPresetSplit('100')} className="px-3 py-1.5 rounded-lg border border-line bg-surface-2 hover:bg-brand hover:text-black text-[12px] font-medium transition-colors">100% Single</button>
              <button type="button" onClick={addSplitRow} className="px-3 py-1.5 rounded-lg border border-brand/50 text-[12px] font-medium inline-flex items-center gap-1 hover:bg-brand-soft">
                <Plus size={13} /> Add Partner
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {splits.map((s) => {
              const pct = Number(s.pct) || 0;
              const shareRs = Math.round((activeNetProfit * pct) / 100);
              return (
                <div key={s.id} className="rounded-xl border border-line bg-surface-2/50 p-3 flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <input className={`${box} h-9 flex-1`} value={s.name} onChange={(e) => updateSplit(s.id, { name: e.target.value })} placeholder="Partner name" />
                    <div className="relative w-20">
                      <input type="number" min={0} max={100} className={`${box} h-9 w-full pe-6 text-center tabular-nums`} value={s.pct} onChange={(e) => updateSplit(s.id, { pct: e.target.value })} />
                      <span className="absolute end-2 top-1/2 -translate-y-1/2 text-[12px] text-content-muted">%</span>
                    </div>
                    {splits.length > 1 && (
                      <button type="button" onClick={() => removeSplit(s.id)} className="text-content-subtle hover:text-bad p-1" aria-label="Remove partner">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between text-[13px]">
                    <span className="text-content-muted">Share ({pct}%)</span>
                    <span className="font-semibold text-[15px] text-content tabular-nums">{formatPKR(shareRs)}</span>
                  </div>
                  {(() => {
                    const st = partnerStatsMap.get(s.name.trim().toLowerCase());
                    if (!st || (st.share === 0 && st.paid === 0)) return null;
                    const showRemaining = st.share > 0 ? st.remaining : (shareRs - st.paid);
                    return (
                      <div className="flex items-center justify-between text-[12px] pt-1.5 border-t border-line/60">
                        <span className="text-content-muted">Paid: <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums">{formatPKR(st.paid)}</strong></span>
                        <span className="text-content-muted">
                          Remaining: <strong className={`tabular-nums ${showRemaining > 0 ? 'text-bad' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatPKR(showRemaining)}</strong>
                        </span>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>

          {showFormer && unsettledFormerPartners.length > 0 && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-semibold text-amber-700 dark:text-amber-300">
                  Unsettled Former Partner{unsettledFormerPartners.length > 1 ? 's' : ''} (excluded from current partners' PDF)
                </div>
                <button
                  type="button"
                  onClick={() => setShowFormer(false)}
                  className="text-[11px] text-amber-700 dark:text-amber-300 hover:underline"
                >
                  Hide
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {unsettledFormerPartners.map((fp) => (
                  <div key={fp.name} className="inline-flex items-center gap-2 rounded-lg border border-amber-500/30 bg-surface px-2.5 py-1 text-[12px]">
                    <span className="font-semibold text-content">{fp.name}</span>
                    <span className={fp.remaining > 0 ? 'text-bad font-medium tabular-nums' : 'text-emerald-600 dark:text-emerald-400 font-medium tabular-nums'}>
                      {fp.remaining > 0 ? `Owed ${formatPKR(fp.remaining)}` : `Overpaid ${formatPKR(Math.abs(fp.remaining))}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPayPartner(fp.name);
                        if (fp.remaining > 0) setPayAmount(String(fp.remaining / 100));
                        setShowFormer(false);
                        document.getElementById('partner-payment-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }}
                      className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 underline hover:opacity-80"
                    >
                      Pay
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-line/60">
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <span className={`font-medium ${totalPct === 100 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                Total Split: {totalPct}% {totalPct === 100 ? '✓' : '(should be 100%)'}
              </span>
              {unsettledFormerPartners.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowFormer((v) => !v)}
                  className="px-2.5 py-1 rounded-lg border border-amber-500/40 bg-amber-500/10 text-[11.5px] font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors"
                >
                  {showFormer ? 'Hide former balances' : `Former Balances (${unsettledFormerPartners.length})`}
                </button>
              )}
              <input className={`${box} h-9 w-48`} value={profitOverride} onChange={(e) => setProfitOverride(e.target.value)} placeholder={`Override Net (${autoNetProfit / 100})`} inputMode="decimal" />
              <input className={`${box} h-9 w-52`} value={profitNotes} onChange={(e) => setProfitNotes(e.target.value)} placeholder="Notes (optional)" />
            </div>
            <Btn tone="primary" icon={<TrendingUp size={15} />} disabled={posting} onClick={handlePostAllSplits}>
              {posting ? 'Posting...' : 'Post all shares to ledger'}
            </Btn>
          </div>
        </section>



        {/* 4. RECORD PAYMENT PAID (with Partner dropdown!) */}
        <section id="partner-payment-box" className="card p-5 flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2 font-semibold text-[14px] text-content">
              <HandCoins size={16} /> Record Payment Paid {hasVehicle ? `· V# ${periodVehicle}` : ''}
            </div>
            {!currentPeriodPosted && (
              <span className="text-[11.5px] text-amber-700 dark:text-amber-300">
                Tip: Click <strong>Post all shares to ledger</strong> above so payments subtract from the posted share.
              </span>
            )}
          </div>
          <label className="flex flex-col gap-1 text-[12px] text-content-muted min-w-[160px]">
            Partner
            <select className={box} value={payPartner} onChange={(e) => setPayPartner(e.target.value)}>
              {partnerNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-content-muted">
            Payment Date
            <input type="date" className={box} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-content-muted">
            Amount Paid (Rs)
            <input className={box} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="0" inputMode="decimal" />
          </label>
          <label className="flex flex-col gap-1 text-[12px] text-content-muted flex-1 min-w-[180px]">
            Notes / Reference
            <input className={box} value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="e.g. Cash, Bank transfer" />
          </label>
          <Btn tone="primary" onClick={handleAddPayment}>Save payment</Btn>
        </section>

        {/* 5. ONE UNIFIED EDITABLE ONGOING LEDGER HISTORY */}
        <section className="card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-line flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-[14px] text-content">
              {hasVehicle ? `Ongoing Ledger — V# ${periodVehicle}` : `Ongoing Ledger${activeLedger ? ` — ${activeLedger.name}` : ''}`} ({summary?.entries.length ?? 0})
            </h2>
            {summary && (
              <button
                type="button"
                onClick={async () => {
                  if (await confirm('Delete ledger?', `Delete ledger "${summary.ledger.name}" and all its entries?`, 'Delete', 'danger')) {
                    await deletePartnerLedger(db, summary.ledger.id);
                    setSelectedId('');
                    toast.success('Ledger deleted');
                    bump();
                  }
                }}
                className="text-[12px] text-bad hover:underline inline-flex items-center gap-1"
              >
                <Trash2 size={13} /> Delete ledger
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="bg-surface-2 text-content-muted text-[12px]">
                <tr>
                  <th className="text-start px-3 py-2.5 font-medium">Date</th>
                  <th className="text-start px-3 py-2.5 font-medium">Partner</th>
                  <th className="text-start px-3 py-2.5 font-medium">Period / Type</th>
                  <th className="text-end px-3 py-2.5 font-medium">Net Profit</th>
                  <th className="text-center px-3 py-2.5 font-medium">Split</th>
                  <th className="text-end px-3 py-2.5 font-medium">Share (+)</th>
                  <th className="text-end px-3 py-2.5 font-medium">Paid (−)</th>
                  <th className="text-end px-3 py-2.5 font-medium">Remaining</th>
                  <th className="text-start px-3 py-2.5 font-medium">Notes</th>
                  <th className="px-3 py-2.5 text-end">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(!summary || summary.entries.length === 0) ? (
                  <tr><td colSpan={10} className="px-4 py-8 text-center text-content-muted">No entries yet. Click "Post all shares to ledger" or record a payment above.</td></tr>
                ) : entriesWithPartnerBalance.map((e) => {
                  const parsed = parseEntryPartner(e);
                  const isEditing = editingId === e.id;
                  if (isEditing) {
                    return (
                      <tr key={e.id} className="border-t border-line bg-brand-soft/20">
                        <td className="px-2 py-2"><input type="date" className={`${cellBox} w-32`} value={editDraft.date} onChange={(ev) => setEditDraft((d) => ({ ...d, date: ev.target.value }))} /></td>
                        <td className="px-2 py-2 text-[11px] text-content-muted" colSpan={2}>
                          <input className={`${cellBox} w-full min-w-[170px]`} value={editDraft.label} onChange={(ev) => setEditDraft((d) => ({ ...d, label: ev.target.value }))} placeholder="Partner | Label" />
                        </td>
                        <td className="px-2 py-2"><input className={`${cellBox} w-24 text-end`} value={editDraft.net} onChange={(ev) => setEditDraft((d) => ({ ...d, net: ev.target.value }))} /></td>
                        <td className="px-2 py-2"><input className={`${cellBox} w-14 text-center`} value={editDraft.pct} onChange={(ev) => setEditDraft((d) => ({ ...d, pct: ev.target.value }))} /></td>
                        <td className="px-2 py-2"><input className={`${cellBox} w-24 text-end`} value={editDraft.share} onChange={(ev) => setEditDraft((d) => ({ ...d, share: ev.target.value }))} /></td>
                        <td className="px-2 py-2"><input className={`${cellBox} w-24 text-end`} value={editDraft.paid} onChange={(ev) => setEditDraft((d) => ({ ...d, paid: ev.target.value }))} /></td>
                        <td className="px-2 py-2 text-end text-[12px] text-content-muted">auto</td>
                        <td className="px-2 py-2"><input className={`${cellBox} w-32`} value={editDraft.notes} onChange={(ev) => setEditDraft((d) => ({ ...d, notes: ev.target.value }))} /></td>
                        <td className="px-2 py-2 text-end whitespace-nowrap">
                          <button type="button" onClick={() => saveEdit(e)} className="text-emerald-600 p-1 hover:bg-surface-2 rounded" title="Save"><Check size={15} /></button>
                          <button type="button" onClick={() => setEditingId(null)} className="text-content-subtle p-1 hover:bg-surface-2 rounded" title="Cancel"><X size={15} /></button>
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={e.id} className="border-t border-line/60 hover:bg-surface-2/50">
                      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">{e.entry_date}</td>
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap">{parsed.partner || '—'}</td>
                      <td className="px-3 py-2.5">
                        {e.kind === 'payment'
                          ? <span className="text-emerald-600 dark:text-emerald-400 font-medium">Payment Paid</span>
                          : <span>{parsed.label || 'Profit Share'}</span>}
                      </td>
                      <td className="px-3 py-2.5 text-end tabular-nums">{e.kind === 'payment' ? '—' : formatPKR(e.net_profit)}</td>
                      <td className="px-3 py-2.5 text-center tabular-nums">{e.kind === 'payment' ? '—' : `${e.split_pct}%`}</td>
                      <td className="px-3 py-2.5 text-end tabular-nums font-medium">{e.share_amount ? formatPKR(e.share_amount) : '—'}</td>
                      <td className="px-3 py-2.5 text-end tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">{e.paid_amount ? formatPKR(e.paid_amount) : '—'}</td>
                      <td className={`px-3 py-2.5 text-end tabular-nums font-semibold ${e.partner_running_balance > 0 ? 'text-bad' : 'text-emerald-600 dark:text-emerald-400'}`}>{formatPKR(e.partner_running_balance)}</td>
                      <td className="px-3 py-2.5 text-content-muted">{e.notes ?? '—'}</td>
                      <td className="px-3 py-2.5 text-end whitespace-nowrap">
                        <button type="button" aria-label="Edit entry" onClick={() => startEdit(e)} className="text-content-subtle hover:text-content p-1"><Pencil size={14} /></button>
                        <button
                          type="button"
                          aria-label="Delete entry"
                          onClick={async () => {
                            if (await confirm('Delete entry?', 'Remove this entry from the ongoing ledger?', 'Delete', 'danger')) {
                              await deletePartnerEntry(db, e.id);
                              toast.success('Entry deleted');
                              bump();
                            }
                          }}
                          className="text-content-subtle hover:text-bad p-1"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </Page>
  );
}
