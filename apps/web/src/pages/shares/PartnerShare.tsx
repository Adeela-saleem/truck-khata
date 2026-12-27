import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { FileBarChart2, HandCoins, Plus, Trash2, TrendingUp, Users } from 'lucide-react';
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
  type PartnerLedgerSummary,
} from '../../core/repo/shares';
import { useAuth } from '../../app/auth';
import { useApp, useData } from '../../app/context';
import { useDialog } from '../../app/dialog';
import { Btn, Money } from '../../ui/bits';
import { Page } from '../../ui/Page';
import { PrintButton } from '../../ui/record';

const box = 'h-10 rounded-[10px] border border-line bg-surface px-3 text-[13px] text-content outline-none focus:border-brand';

type SplitRow = { id: string; name: string; pct: string };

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

export default function PartnerShare() {
  const { db } = useApp();
  const { user } = useAuth();
  const { confirm, toast } = useDialog();
  const location = useLocation();
  const prefill = (location.state as { vehicle?: string; month?: string; monthCount?: number } | null) ?? null;

  const [rev, setRev] = useState(0);
  const bump = () => setRev((x) => x + 1);

  const { data: ledgers } = useData((d) => listPartnerLedgers(d), [rev]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [posting, setPosting] = useState(false);

  const { data: summary } = useData<PartnerLedgerSummary | null>(
    (d) => (selectedId ? getPartnerLedgerSummary(d, selectedId) : Promise.resolve(null)),
    [selectedId, rev],
  );

  const { data: knownVehicles } = useData(async (d) => {
    const [cycles, ins, bills] = await Promise.all([listCycles(d, {}), listInsurance(d), listBills(d, {})]);
    const set = new Set<string>();
    for (const v of [...cycles.map((c) => c.vehicle), ...ins.map((i) => i.vehicle), ...bills.map((b) => b.vehicle)]) {
      if (v && v.trim()) set.add(v.trim().toUpperCase());
    }
    return [...set].sort();
  }, []);

  // Live Report Period Filter (auto-pulls FULL report data!)
  const [periodMonth, setPeriodMonth] = useState(prefill?.month ?? today().slice(0, 7));
  const [periodCount, setPeriodCount] = useState(prefill?.monthCount ?? 1);
  const [periodVehicle, setPeriodVehicle] = useState(prefill?.vehicle ?? '');
  const hasVehicle = Boolean(periodVehicle.trim());
  const visibleLedgers = useMemo(() => {
    const all = ledgers ?? [];
    if (!periodVehicle.trim()) return all;
    const target = referenceKey(periodVehicle);
    return all.filter((l) => referenceKey(l.vehicle) === target);
  }, [ledgers, periodVehicle]);
  useEffect(() => {
    if (visibleLedgers.length === 0) {
      if (selectedId) setSelectedId('');
      return;
    }
    if (!visibleLedgers.some((l) => l.id === selectedId)) {
      setSelectedId(visibleLedgers[0].id);
    }
  }, [visibleLedgers, selectedId]);
  const [profitOverride, setProfitOverride] = useState('');
  const [profitNotes, setProfitNotes] = useState('');

  // Multi-partner split calculator (supports 1, 2, 3, 4+ partners e.g. 50/50, 50/35/15, 100%)
  const [splits, setSplits] = useState<SplitRow[]>([
    { id: 'p1', name: 'Partner 1', pct: '50' },
    { id: 'p2', name: 'Partner 2', pct: '50' },
  ]);

  const setPresetSplit = (preset: '50-50' | '100' | '50-35-15') => {
    if (preset === '50-50') {
      setSplits([
        { id: 'p1', name: 'Partner 1', pct: '50' },
        { id: 'p2', name: 'Partner 2', pct: '50' },
      ]);
    } else if (preset === '100') {
      setSplits([{ id: 'p1', name: 'Partner 1', pct: '100' }]);
    } else {
      setSplits([
        { id: 'p1', name: 'Partner 1', pct: '50' },
        { id: 'p2', name: 'Partner 2', pct: '35' },
        { id: 'p3', name: 'Partner 3', pct: '15' },
      ]);
    }
  };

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
  const addSplitRow = () => {
    setSplits((prev) => rebalanceEvenly([...prev, { id: `p-${Date.now()}`, name: `Partner ${prev.length + 1}`, pct: '0' }]));
  };
  const updateSplit = (id: string, patch: Partial<Pick<SplitRow, 'name' | 'pct'>>) => {
    setSplits((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };
  const removeSplit = (id: string) => {
    setSplits((prev) => (prev.length > 1 ? rebalanceEvenly(prev.filter((s) => s.id !== id)) : prev));
  };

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

  // Pull FULL Monthly Report automatically!
  const { data: liveReport } = useData<ReportResult>(async (d) => {
    const manualCostRows = loadSavedCosts(user?.id, periodMonth, safeCount, periodVehicle);
    return buildReport(d, 'vehicle', {
      range: periodRange,
      vehicle: periodVehicle.trim() || undefined,
      manualCostRows,
    });
  }, [periodRange.from, periodRange.to, periodVehicle, safeCount, periodMonth, user?.id, rev]);

  const grossProfit = liveReport?.totals.find((x) => x.label === 'report.grossProfit')?.value ?? 0;
  const monthlyCosts = useMemo(() => {
    if (!liveReport) return [];
    return liveReport.totals.filter((x) => x.cost || x.label === '');
  }, [liveReport]);
  const bachatValue = liveReport?.totals.find((x) => x.label === 'report.bachat')?.value;
  const autoNetProfit = bachatValue !== undefined ? bachatValue : grossProfit;
  const activeNetProfit = profitOverride.trim() !== '' ? (parseMoney(profitOverride) ?? 0) : autoNetProfit;

  const totalPct = splits.reduce((s, r) => s + (Number(r.pct) || 0), 0);

  // New ledger form
  const [showNewLedger, setShowNewLedger] = useState(false);
  const [nlName, setNlName] = useState('');
  const [nlVehicle, setNlVehicle] = useState(prefill?.vehicle ?? '');
  const [nlSplit, setNlSplit] = useState(50);
  const [nlOpening, setNlOpening] = useState('');

  // Payment form
  const [payDate, setPayDate] = useState(today());
  const [payAmount, setPayAmount] = useState('');
  const [payNotes, setPayNotes] = useState('');

  const handleCreateLedger = async () => {
    if (!nlName.trim()) { toast.error('Enter a partner / account name'); return; }
    const opening = nlOpening.trim() ? (parseMoney(nlOpening) ?? 0) : 0;
    const created = await createPartnerLedger(db, {
      name: nlName,
      vehicle: nlVehicle,
      defaultSplit: nlSplit,
      openingBalance: opening,
    });
    setSelectedId(created.id);
    setShowNewLedger(false);
    setNlName('');
    setNlOpening('');
    toast.success('Partner ledger created');
    bump();
  };

  // Post all multi-partner splits directly to matching ledgers (skips duplicates for the same period!)
  const handlePostAllSplits = async () => {
    if (posting) return;
    const valid = splits.filter((s) => s.name.trim() && (Number(s.pct) || 0) > 0);
    if (valid.length === 0) { toast.error('Add at least one partner with % > 0'); return; }

    setPosting(true);
    try {
      let currentLedgers = await listPartnerLedgers(db);
      let lastId = selectedId;
      let postedCount = 0;
      let skippedCount = 0;

      for (const s of valid) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(s.pct) || 0)));
        const targetName = s.name.trim();
        let found = currentLedgers.find(
          (l) => l.name.toLowerCase() === targetName.toLowerCase()
            && referenceKey(l.vehicle) === referenceKey(periodVehicle),
        );
        if (!found) {
          found = await createPartnerLedger(db, {
            name: targetName,
            vehicle: periodVehicle || undefined,
            defaultSplit: pct,
            openingBalance: 0,
          });
          currentLedgers = [found, ...currentLedgers];
        } else {
          const existing = await getPartnerLedgerSummary(db, found.id);
          const alreadyPosted = existing?.entries.some(
            (e) => e.kind === 'profit_share' && (e.period_label ?? '').trim() === periodLabel.trim(),
          );
          if (alreadyPosted) {
            skippedCount += 1;
            lastId = found.id;
            continue;
          }
        }
        await addPartnerProfitShare(db, {
          ledgerId: found.id,
          entryDate: today(),
          periodLabel,
          netProfit: activeNetProfit,
          splitPct: pct,
          notes: profitNotes || `Split: ${valid.map((x) => `${x.name} ${x.pct}%`).join(' / ')}`,
        });
        postedCount += 1;
        lastId = found.id;
      }

      setSelectedId(lastId);
      setProfitOverride('');
      setProfitNotes('');
      if (postedCount > 0 && skippedCount > 0) {
        toast.success(`Posted ${postedCount} share(s); skipped ${skippedCount} already-posted duplicate(s)`);
      } else if (postedCount > 0) {
        toast.success(`Posted ${postedCount} partner share(s) to ledger`);
      } else {
        toast.info(`Already posted for ${periodLabel} — duplicate skipped`);
      }
      bump();
    } finally {
      setPosting(false);
    }
  };

  const handleAddPayment = async () => {
    if (!summary) return;
    const amt = parseMoney(payAmount);
    if (!amt || amt <= 0) { toast.error('Enter a valid payment amount'); return; }
    await addPartnerPayment(db, {
      ledgerId: summary.ledger.id,
      entryDate: payDate,
      paidAmount: amt,
      notes: payNotes,
    });
    setPayAmount('');
    setPayNotes('');
    toast.success('Payment recorded');
    bump();
  };

  const buildPdf = (): PrintDocument => {
    const l = summary?.ledger;
    const repCols = liveReport?.columns ?? [];
    const repRows = (liveReport?.rows ?? []).map((row) => repCols.map((c) => {
      const val = row[c.key];
      if (c.type === 'money') return formatPKR(Number(val ?? 0));
      return val === null || val === undefined || val === '' ? '—' : String(val);
    }));
    const repNum = repCols.flatMap((c, i) => (c.type === 'money' ? [i] : []));

    const splitRows = splits.map((s) => {
      const pct = Number(s.pct) || 0;
      const amt = Math.round((activeNetProfit * pct) / 100);
      return [s.name.trim() || 'Partner', `${pct}%`, formatPKR(amt)];
    });

    const ledgerRows = (summary?.entries ?? []).map((e) => [
      e.entry_date,
      e.kind === 'payment' ? 'Payment Paid' : (e.period_label ?? 'Profit Share'),
      e.kind === 'payment' ? '—' : formatPKR(e.net_profit),
      e.kind === 'payment' ? '—' : `${e.split_pct}%`,
      e.share_amount ? formatPKR(e.share_amount) : '—',
      e.paid_amount ? formatPKR(e.paid_amount) : '—',
      formatPKR(e.running_balance),
      e.notes ?? '—',
    ]);

    const costSummaryRows: [string, string][] = [
      ['Trips Net Profit', formatPKR(grossProfit)],
      ...monthlyCosts.map((c): [string, string] => [c.text ?? c.label, c.empty ? '—' : formatPKR(Math.abs(c.value))]),
      ['Net Profit for Split', formatPKR(activeNetProfit)],
    ];

    const sections: PrintDocument['sections'] = [
      {
        type: 'table',
        title: `1. Trip Report (${periodLabel}${periodVehicle ? ` · V# ${periodVehicle}` : ''})`,
        head: repCols.map((c) => c.text ?? c.key),
        rows: repRows.length ? repRows : [repCols.map((_, i) => (i === 0 ? 'No trips in this period' : ''))],
        numeric: repNum,
      },
      {
        type: 'totals',
        title: '2. Report Net Profit Summary',
        compact: true,
        totals: costSummaryRows,
      },
      {
        type: 'table',
        title: `3. Profit Distribution (${periodLabel})`,
        head: ['Partner Name', 'Share %', 'Share Amount'],
        rows: splitRows,
        numeric: [1, 2],
      },
    ];

    if (summary && l) {
      sections.push({
        type: 'table',
        title: `4. Ongoing Ledger History — ${l.name}`,
        head: ['Date', 'Period / Entry', 'Net Profit', 'Split', 'Partner Share', 'Paid', 'Remaining', 'Notes'],
        rows: ledgerRows.length ? ledgerRows : [['—', 'No entries yet', '—', '—', '—', '—', formatPKR(l.opening_balance), '—']],
        numeric: [2, 3, 4, 5, 6],
      });
      sections.push({
        type: 'totals',
        title: `5. Final Settlement — ${l.name}`,
        compact: true,
        totals: [
          ...(!(hasVehicle || l.vehicle) ? [['Opening Balance', formatPKR(l.opening_balance)] as [string, string]] : []),
          ['Total Net Profit', formatPKR(summary.total_net_profit)],
          ['Total Partner Share', formatPKR(summary.total_share)],
          ['Total Paid', formatPKR(summary.total_paid)],
          ['Remaining Balance', formatPKR(summary.remaining_balance)],
        ],
        note: (hasVehicle || l.vehicle) ? 'Remaining Balance = Total Partner Share − Total Paid' : 'Remaining Balance = Opening Balance + Total Partner Share − Total Paid',
      });
    }

    return {
      title: 'Complete Partner Share Report',
      aside: (l?.vehicle || periodVehicle) ? `V# ${l?.vehicle || periodVehicle}` : undefined,
      subtitle: [periodLabel, l ? `Partner: ${l.name}` : undefined].filter(Boolean).join('  |  '),
      landscape: true,
      sections,
    };
  };

  const reportCols = liveReport?.columns ?? [];
  const reportRows = liveReport?.rows ?? [];

  return (
    <Page
      title="Partner Share"
      subtitle="Live report profit distribution & ongoing multi-year ledger"
      actions={<>
        <PrintButton build={buildPdf} label="Download Complete PDF" />
        <Btn tone="primary" icon={<Plus size={16} />} onClick={() => setShowNewLedger((v) => !v)}>New ledger</Btn>
      </>}
    >
      <div className="flex flex-col gap-5">
        {/* 1. LIVE REPORT DATA (Auto-pulled from Monthly Report!) */}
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
                <input className={`${box} h-9 w-32`} value={periodVehicle} list="share-vehicles" onChange={(e) => setPeriodVehicle(e.target.value.toUpperCase())} placeholder="All trucks" />
                <datalist id="share-vehicles">{(knownVehicles ?? []).map((v) => <option key={v} value={v} />)}</datalist>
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
                      No trips found for {periodLabel}{periodVehicle ? ` · V# ${periodVehicle}` : ''}.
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

          {/* Summary strip: Trips Profit − Monthly Costs = Net Profit */}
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

        {/* 2. MULTI-PARTNER PROFIT SPLIT CALCULATOR (50/50, 50/35/15, 100%, custom!) */}
        <section className="card p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[15px] text-content">
              <Users size={18} /> Profit Distribution ({periodLabel})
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
                    <input
                      className={`${box} h-9 flex-1`}
                      value={s.name}
                      onChange={(e) => updateSplit(s.id, { name: e.target.value })}
                      placeholder="Partner name"
                    />
                    <div className="relative w-20">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        className={`${box} h-9 w-full pe-6 text-center tabular-nums`}
                        value={s.pct}
                        onChange={(e) => updateSplit(s.id, { pct: e.target.value })}
                      />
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
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-line/60">
            <div className="flex flex-wrap items-center gap-3 text-[13px]">
              <span className={`font-medium ${totalPct === 100 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                Total Split: {totalPct}% {totalPct === 100 ? '✓' : '(should be 100%)'}
              </span>
              <input
                className={`${box} h-9 w-48`}
                value={profitOverride}
                onChange={(e) => setProfitOverride(e.target.value)}
                placeholder={`Override Net (${autoNetProfit / 100})`}
                inputMode="decimal"
              />
              <input
                className={`${box} h-9 w-52`}
                value={profitNotes}
                onChange={(e) => setProfitNotes(e.target.value)}
                placeholder="Notes (optional)"
              />
            </div>
            <Btn tone="primary" icon={<TrendingUp size={15} />} disabled={posting} onClick={handlePostAllSplits}>
              {posting ? 'Posting...' : 'Post all shares to ledger'}
            </Btn>
          </div>
        </section>

        {/* Optional create manual ledger form */}
        {showNewLedger && (
          <section className="card p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Partner / Account name *
              <input className={box} value={nlName} onChange={(e) => setNlName(e.target.value)} placeholder="e.g. Investor / Owner" />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Vehicle # (optional)
              <input className={box} value={nlVehicle} list="share-vehicles" onChange={(e) => setNlVehicle(e.target.value.toUpperCase())} placeholder="e.g. SAC-2888" />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Default Split %
              <input type="number" min={0} max={100} className={box} value={nlSplit} onChange={(e) => setNlSplit(Number(e.target.value) || 0)} />
            </label>
            {!hasVehicle && !nlVehicle.trim() && (
              <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                Opening Balance (Rs)
                <input className={box} value={nlOpening} onChange={(e) => setNlOpening(e.target.value)} placeholder="0" inputMode="decimal" />
              </label>
            )}
            <div className="flex gap-2">
              <Btn tone="primary" onClick={handleCreateLedger}>Create</Btn>
              <Btn onClick={() => setShowNewLedger(false)}>Cancel</Btn>
            </div>
          </section>
        )}

        {/* 3. ONGOING LEDGERS & PAYMENT HISTORY (Year-over-year carry forward) */}
        {visibleLedgers.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[12px] font-medium text-content-muted me-1">
                {hasVehicle ? `Ledgers for V# ${periodVehicle}:` : 'Saved Ledgers:'}
              </span>
              {visibleLedgers.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setSelectedId(l.id)}
                  className={`px-3.5 py-2 rounded-[10px] text-[13px] font-medium border transition-colors ${selectedId === l.id ? 'bg-brand text-black border-brand' : 'bg-surface border-line text-content hover:bg-surface-2'}`}
                >
                  {l.name}{l.vehicle ? ` · V# ${l.vehicle}` : ''} ({l.default_split}%)
                </button>
              ))}
              {summary && (
                <button
                  type="button"
                  onClick={async () => {
                    if (await confirm('Delete ledger?', `Delete "${summary.ledger.name}" and all its share/payment entries?`, 'Delete', 'danger')) {
                      await deletePartnerLedger(db, summary.ledger.id);
                      setSelectedId('');
                      toast.success('Ledger deleted');
                      bump();
                    }
                  }}
                  className="ms-auto text-[12px] text-bad hover:underline inline-flex items-center gap-1"
                >
                  <Trash2 size={13} /> Delete ledger
                </button>
              )}
            </div>

            {summary && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="card p-4">
                    <p className="text-[12px] text-content-muted">Total Net Profit</p>
                    <Money value={summary.total_net_profit} className="mt-1 text-[20px] font-semibold" />
                  </div>
                  <div className="card p-4">
                    <p className="text-[12px] text-content-muted">Total Partner Share</p>
                    <Money value={summary.total_share} className="mt-1 text-[20px] font-semibold" />
                  </div>
                  <div className="card p-4">
                    <p className="text-[12px] text-content-muted">Total Paid</p>
                    <Money value={summary.total_paid} tone="good" className="mt-1 text-[20px] font-semibold" />
                  </div>
                  <div className="card p-4 border-brand/50 bg-brand-soft/40">
                    <p className="text-[12px] font-medium text-content">Remaining Balance</p>
                    <Money value={summary.remaining_balance} tone={summary.remaining_balance > 0 ? 'bad' : 'good'} className="mt-1 text-[22px] font-semibold" />
                    {!hasVehicle && !summary.ledger.vehicle && <p className="text-[11px] text-content-subtle mt-0.5">Incl. opening: {formatPKR(summary.ledger.opening_balance)}</p>}
                  </div>
                </div>

                {/* Record payment card */}
                <section className="card p-5 flex flex-wrap items-end gap-3">
                  <div className="flex items-center gap-2 font-semibold text-[14px] text-content w-full">
                    <HandCoins size={16} /> Record Payment Paid to {summary.ledger.name}
                  </div>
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

                {/* Ledger History */}
                <section className="card overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
                    <h2 className="font-semibold text-[14px] text-content">{summary.ledger.name} — Ongoing Ledger History ({summary.entries.length})</h2>
                    {!hasVehicle && !summary.ledger.vehicle && <span className="text-[12px] text-content-muted">Opening: {formatPKR(summary.ledger.opening_balance)}</span>}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-[13px]">
                      <thead className="bg-surface-2 text-content-muted text-[12px]">
                        <tr>
                          <th className="text-start px-4 py-2.5 font-medium">Date</th>
                          <th className="text-start px-4 py-2.5 font-medium">Period / Type</th>
                          <th className="text-end px-4 py-2.5 font-medium">Net Profit</th>
                          <th className="text-center px-4 py-2.5 font-medium">Split</th>
                          <th className="text-end px-4 py-2.5 font-medium">Share (+)</th>
                          <th className="text-end px-4 py-2.5 font-medium">Paid (−)</th>
                          <th className="text-end px-4 py-2.5 font-medium">Remaining</th>
                          <th className="text-start px-4 py-2.5 font-medium">Notes</th>
                          <th className="px-3 py-2.5" />
                        </tr>
                      </thead>
                      <tbody>
                        {summary.entries.length === 0 ? (
                          <tr><td colSpan={9} className="px-4 py-8 text-center text-content-muted">No entries yet. Click "Post all shares to ledger" or record a payment above.</td></tr>
                        ) : summary.entries.map((e) => (
                          <tr key={e.id} className="border-t border-line/60 hover:bg-surface-2/50">
                            <td className="px-4 py-2.5 whitespace-nowrap tabular-nums">{e.entry_date}</td>
                            <td className="px-4 py-2.5 font-medium">
                              {e.kind === 'payment'
                                ? <span className="text-emerald-600 dark:text-emerald-400">Payment Paid</span>
                                : <span>{e.period_label ?? 'Profit Share'}</span>}
                            </td>
                            <td className="px-4 py-2.5 text-end tabular-nums">{e.kind === 'payment' ? '—' : formatPKR(e.net_profit)}</td>
                            <td className="px-4 py-2.5 text-center tabular-nums">{e.kind === 'payment' ? '—' : `${e.split_pct}%`}</td>
                            <td className="px-4 py-2.5 text-end tabular-nums font-medium">{e.share_amount ? formatPKR(e.share_amount) : '—'}</td>
                            <td className="px-4 py-2.5 text-end tabular-nums text-emerald-600 dark:text-emerald-400 font-medium">{e.paid_amount ? formatPKR(e.paid_amount) : '—'}</td>
                            <td className="px-4 py-2.5 text-end tabular-nums font-semibold">{formatPKR(e.running_balance)}</td>
                            <td className="px-4 py-2.5 text-content-muted">{e.notes ?? '—'}</td>
                            <td className="px-3 py-2.5 text-end">
                              <button
                                type="button"
                                aria-label="Delete entry"
                                onClick={async () => {
                                  if (await confirm('Delete entry?', 'Remove this entry from the partner ledger?', 'Delete', 'danger')) {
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
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </div>
    </Page>
  );
}
