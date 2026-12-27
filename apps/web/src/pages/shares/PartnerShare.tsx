import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { HandCoins, Plus, Trash2, TrendingUp } from 'lucide-react';
import { monthRange, parseISODate, today } from '../../core/domain/dates';
import { referenceKey } from '../../core/domain/keys';
import { formatPKR, parseMoney } from '../../core/domain/money';
import type { PrintDocument } from '../../core/print/html';
import { listBills } from '../../core/repo/bills';
import { listCycles } from '../../core/repo/cases';
import { listInsurance } from '../../core/repo/insurance';
import { buildReport, type CustomMonthlyCost } from '../../core/repo/reports';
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
  const prefill = (location.state as { vehicle?: string; month?: string; monthCount?: number; netProfit?: number } | null) ?? null;

  const [rev, setRev] = useState(0);
  const bump = () => setRev((x) => x + 1);

  const { data: ledgers } = useData((d) => listPartnerLedgers(d), [rev]);
  const [selectedId, setSelectedId] = useState<string>('');
  useEffect(() => {
    if (!selectedId && ledgers && ledgers.length > 0) {
      if (prefill?.vehicle) {
        const match = ledgers.find((l) => referenceKey(l.vehicle) === referenceKey(prefill.vehicle));
        setSelectedId(match ? match.id : ledgers[0].id);
      } else {
        setSelectedId(ledgers[0].id);
      }
    }
  }, [ledgers, selectedId, prefill?.vehicle]);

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

  // Create ledger modal state
  const [showNewLedger, setShowNewLedger] = useState(false);
  const [nlName, setNlName] = useState('');
  const [nlVehicle, setNlVehicle] = useState(prefill?.vehicle ?? '');
  const [nlSplit, setNlSplit] = useState(50);
  const [nlOpening, setNlOpening] = useState('');
  const [nlNotes, setNlNotes] = useState('');

  // Add profit period state (linked to Monthly Report)
  const [periodMonth, setPeriodMonth] = useState(prefill?.month ?? today().slice(0, 7));
  const [periodCount, setPeriodCount] = useState(prefill?.monthCount ?? 1);
  const [periodVehicle, setPeriodVehicle] = useState(prefill?.vehicle ?? '');
  const [splitPct, setSplitPct] = useState<number>(50);
  const [profitOverride, setProfitOverride] = useState<string>('');
  const [profitNotes, setProfitNotes] = useState('');

  useEffect(() => {
    if (summary?.ledger) {
      setSplitPct(summary.ledger.default_split);
      if (!prefill?.vehicle && summary.ledger.vehicle) {
        setPeriodVehicle(summary.ledger.vehicle);
      }
    }
  }, [summary?.ledger?.id]);

  // Pull live Net Profit from Monthly Vehicle Report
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

  const { data: pulledNet } = useData(async (d) => {
    const manualCostRows = loadSavedCosts(user?.id, periodMonth, safeCount, periodVehicle);
    const rep = await buildReport(d, 'vehicle', {
      range: periodRange,
      vehicle: periodVehicle.trim() || undefined,
      manualCostRows,
    });
    const bachat = rep.totals.find((x) => x.label === 'report.bachat')?.value;
    const gross = rep.totals.find((x) => x.label === 'report.grossProfit')?.value ?? 0;
    return bachat !== undefined ? bachat : gross;
  }, [periodRange.from, periodRange.to, periodVehicle, safeCount, periodMonth, user?.id, rev]);

  const activeNetProfit = profitOverride.trim() !== '' ? (parseMoney(profitOverride) ?? 0) : (pulledNet ?? 0);
  const calculatedShare = Math.round((activeNetProfit * Math.max(0, Math.min(100, splitPct))) / 100);

  const periodLabel = useMemo(() => {
    if (!periodMonth) return 'All';
    const endShort = parseISODate(`${periodMonth}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
    if (safeCount === 1) return `${endShort} (1 mo)`;
    const startShort = parseISODate(`${startMonth}-01`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
    return `${startShort} – ${endShort} (${safeCount} mo)`;
  }, [periodMonth, startMonth, safeCount]);

  // Record payment state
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
      notes: nlNotes,
    });
    setSelectedId(created.id);
    setShowNewLedger(false);
    setNlName('');
    setNlOpening('');
    setNlNotes('');
    toast.success('Partner ledger created');
    bump();
  };

  const handleAddProfit = async () => {
    if (!summary) return;
    await addPartnerProfitShare(db, {
      ledgerId: summary.ledger.id,
      entryDate: today(),
      periodLabel,
      netProfit: activeNetProfit,
      splitPct,
      notes: profitNotes,
    });
    setProfitOverride('');
    setProfitNotes('');
    toast.success('Profit share posted to ledger');
    bump();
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
    const rows = (summary?.entries ?? []).map((e) => [
      e.entry_date,
      e.kind === 'payment' ? 'Payment Paid' : (e.period_label ?? 'Profit Share'),
      e.kind === 'payment' ? '—' : formatPKR(e.net_profit),
      e.kind === 'payment' ? '—' : `${e.split_pct}%`,
      e.share_amount ? formatPKR(e.share_amount) : '—',
      e.paid_amount ? formatPKR(e.paid_amount) : '—',
      formatPKR(e.running_balance),
      e.notes ?? '—',
    ]);
    return {
      title: 'Partner Share Statement',
      aside: l?.vehicle ? `V# ${l.vehicle}` : undefined,
      subtitle: l ? `${l.name}  |  Default Split: ${l.default_split}%  |  Opening Balance: ${formatPKR(l.opening_balance)}` : undefined,
      landscape: true,
      sections: [
        {
          type: 'table',
          head: ['Date', 'Period / Entry', 'Net Profit', 'Split', 'Partner Share', 'Paid', 'Remaining', 'Notes'],
          rows,
          numeric: [2, 3, 4, 5, 6],
        },
        {
          type: 'totals',
          compact: true,
          totals: [
            ['Opening Balance', formatPKR(l?.opening_balance ?? 0)],
            ['Total Net Profit', formatPKR(summary?.total_net_profit ?? 0)],
            ['Total Partner Share', formatPKR(summary?.total_share ?? 0)],
            ['Total Paid', formatPKR(summary?.total_paid ?? 0)],
            ['Remaining Balance', formatPKR(summary?.remaining_balance ?? 0)],
          ],
          note: 'Remaining Balance = Opening Balance + Total Partner Share − Total Paid',
        },
      ],
    };
  };

  return (
    <Page
      title="Partner Share"
      subtitle="Ongoing multi-year profit split & payment ledger"
      actions={<>
        {summary && <PrintButton build={buildPdf} />}
        <Btn tone="primary" icon={<Plus size={16} />} onClick={() => setShowNewLedger((v) => !v)}>New ledger</Btn>
      </>}
    >
      <div className="flex flex-col gap-5">
        {showNewLedger && (
          <section className="card p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Partner / Account name *
              <input className={box} value={nlName} onChange={(e) => setNlName(e.target.value)} placeholder="e.g. Investor / Owner" />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Vehicle # (optional)
              <input className={box} value={nlVehicle} list="share-vehicles" onChange={(e) => setNlVehicle(e.target.value.toUpperCase())} placeholder="e.g. SAC-2888" />
              <datalist id="share-vehicles">{(knownVehicles ?? []).map((v) => <option key={v} value={v} />)}</datalist>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Default Split
              <select className={box} value={nlSplit} onChange={(e) => setNlSplit(Number(e.target.value))}>
                <option value={50}>50 / 50 Split (50%)</option>
                <option value={100}>All Partner (100%)</option>
                <option value={60}>60% Partner</option>
                <option value={70}>70% Partner</option>
                <option value={40}>40% Partner</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-content-muted">
              Opening Balance (Rs)
              <input className={box} value={nlOpening} onChange={(e) => setNlOpening(e.target.value)} placeholder="0" inputMode="decimal" />
            </label>
            <div className="flex gap-2">
              <Btn tone="primary" onClick={handleCreateLedger}>Create</Btn>
              <Btn onClick={() => setShowNewLedger(false)}>Cancel</Btn>
            </div>
          </section>
        )}

        {(!ledgers || ledgers.length === 0) ? (
          <section className="card p-10 text-center">
            <h2 className="text-[16px] font-semibold text-content">No partner ledger yet</h2>
            <p className="mt-1 text-[13px] text-content-muted max-w-md mx-auto">
              Create an ongoing ledger to track 50/50 or 100% profit splits, payments made, and remaining balance carried forward across months and years.
            </p>
            <div className="mt-4">
              <Btn tone="primary" icon={<Plus size={16} />} onClick={() => setShowNewLedger(true)}>Create first ledger</Btn>
            </div>
          </section>
        ) : (
          <>
            {/* Ledger selector */}
            <div className="flex flex-wrap items-center gap-2">
              {ledgers.map((l) => (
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
                {/* Running totals */}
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
                    <p className="text-[11px] text-content-subtle mt-0.5">Incl. opening: {formatPKR(summary.ledger.opening_balance)}</p>
                  </div>
                </div>

                {/* Two side-by-side action cards */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Card A: Add Profit Share Period (linked to Monthly Report) */}
                  <section className="card p-5 flex flex-col gap-3">
                    <div className="flex items-center gap-2 font-semibold text-[15px] text-content">
                      <TrendingUp size={17} /> Post Profit Period (from Reports)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        End Month
                        <input type="month" className={box} value={periodMonth} onChange={(e) => setPeriodMonth(e.target.value)} />
                      </label>
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Months
                        <input type="number" min={1} max={24} className={`${box} text-center`} value={periodCount} onChange={(e) => setPeriodCount(Math.max(1, Math.min(24, Number(e.target.value) || 1)))} />
                      </label>
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Vehicle #
                        <input className={box} value={periodVehicle} list="share-vehicles" onChange={(e) => setPeriodVehicle(e.target.value.toUpperCase())} placeholder="All" />
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Net Profit from Report (editable)
                        <input className={box} value={profitOverride} onChange={(e) => setProfitOverride(e.target.value)} placeholder={String((pulledNet ?? 0) / 100)} inputMode="decimal" />
                        <span className="text-[11px] text-content-subtle">Report auto-value: {formatPKR(pulledNet ?? 0)} ({periodLabel})</span>
                      </label>
                      <div className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Split Option
                        <div className="flex gap-1.5">
                          <button type="button" onClick={() => setSplitPct(50)} className={`flex-1 h-10 rounded-[10px] border text-[12px] font-medium ${splitPct === 50 ? 'bg-brand text-black border-brand' : 'border-line bg-surface'}`}>50/50</button>
                          <button type="button" onClick={() => setSplitPct(100)} className={`flex-1 h-10 rounded-[10px] border text-[12px] font-medium ${splitPct === 100 ? 'bg-brand text-black border-brand' : 'border-line bg-surface'}`}>100%</button>
                          <input type="number" min={0} max={100} value={splitPct} onChange={(e) => setSplitPct(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className={`${box} w-16 text-center`} title="Custom %" />
                        </div>
                      </div>
                    </div>
                    <input className={box} value={profitNotes} onChange={(e) => setProfitNotes(e.target.value)} placeholder="Notes (optional)" />
                    <div className="flex items-center justify-between pt-1">
                      <div className="text-[13px] text-content-muted">
                        Partner Share ({splitPct}%): <strong className="text-content ms-1">{formatPKR(calculatedShare)}</strong>
                      </div>
                      <Btn tone="primary" onClick={handleAddProfit}>Post to ledger</Btn>
                    </div>
                  </section>

                  {/* Card B: Record Payment Made */}
                  <section className="card p-5 flex flex-col gap-3">
                    <div className="flex items-center gap-2 font-semibold text-[15px] text-content">
                      <HandCoins size={17} /> Record Payment Paid to Partner
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Payment Date
                        <input type="date" className={box} value={payDate} onChange={(e) => setPayDate(e.target.value)} />
                      </label>
                      <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                        Amount Paid (Rs)
                        <input className={box} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} placeholder="0" inputMode="decimal" />
                      </label>
                    </div>
                    <label className="flex flex-col gap-1 text-[12px] text-content-muted">
                      Notes / Reference (optional)
                      <input className={box} value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="e.g. Cash, Bank transfer, JazzCash" />
                    </label>
                    <div className="mt-auto flex items-center justify-between pt-1">
                      <span className="text-[12px] text-content-subtle">Auto-deducts from Remaining Balance</span>
                      <Btn tone="primary" onClick={handleAddPayment}>Save payment</Btn>
                    </div>
                  </section>
                </div>

                {/* Running ledger table */}
                <section className="card overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
                    <h2 className="font-semibold text-[14px] text-content">Ongoing Ledger History ({summary.entries.length})</h2>
                    <span className="text-[12px] text-content-muted">Opening: {formatPKR(summary.ledger.opening_balance)}</span>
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
                          <tr><td colSpan={9} className="px-4 py-8 text-center text-content-muted">No entries yet. Post a profit period or record a payment above.</td></tr>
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
