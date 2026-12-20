import { sum, type Direction } from '../domain/calc';
import { inRange, type DateRange } from '../domain/dates';
import { referenceKey } from '../domain/keys';
import type { Db } from '../db/core';
import { adaTotals, listAda } from './ada';
import { listBills } from './bills';
import { getCaseView, listCycles, sheetTotals, type CaseView, type CycleRow } from './cases';
import { listInsurance } from './insurance';
import { listParties, partyAccount } from './parties';

export type ReportKind = 'vehicle' | 'cycles' | 'confirmed' | 'provisional' | 'ada' | 'party' | 'bills' | 'insurance';

export const fixedCostKeys = ['salary', 'tyre', 'munshiyana', 'spare', 'trolley'] as const;
export type FixedCostKey = (typeof fixedCostKeys)[number];
export type ManualMonthlyCosts = Partial<Record<FixedCostKey, number | null>>;
export type CustomMonthlyCost = { id: string; key?: FixedCostKey; label: string; amount: number | null; empty?: boolean };
export type ReportFilter = {
  range: DateRange;
  caseNo?: string;
  vehicle?: string;
  party?: string;
  route?: string;
  direction?: Direction;
  manualCosts?: ManualMonthlyCosts;
  manualCostRows?: CustomMonthlyCost[];
};

export type ColumnType = 'text' | 'money' | 'date' | 'status';
/** `text` overrides the translated `label`, for dynamic expense names typed on a trip. */
export type ReportColumn = { key: string; label: string; text?: string; type: ColumnType };
export type ReportRow = Record<string, string | number | null>;
/** `label` is a translation key; `text` is used as-is instead, for names typed by the user. */
/** `cost` marks a monthly cost taken off after the trips (the bottom block of the monthly sheet). */
export type ReportTotal = { label: string; text?: string; value: number; tone?: 'good' | 'bad' | 'muted'; cost?: boolean; empty?: boolean };
/** `foot` is a totals row under the table, keyed like the rows. */
export type ReportResult = { kind: ReportKind; columns: ReportColumn[]; rows: ReportRow[]; totals: ReportTotal[]; foot?: ReportRow };

const col = (key: string, label: string, type: ColumnType = 'text', text?: string): ReportColumn => ({ key, label, type, text });

async function cycleReport(db: Db, kind: 'cycles' | 'confirmed' | 'provisional', filter: ReportFilter): Promise<ReportResult> {
  const all = await listCycles(db, { caseNo: filter.caseNo, vehicle: filter.vehicle, party: filter.party, route: filter.route, range: filter.range });
  const cycles = all.filter((c) => kind === 'cycles' || (kind === 'confirmed' ? c.summary.confirmed : !c.summary.confirmed));
  const confirmed = cycles.filter((c) => c.summary.confirmed);
  const provisional = cycles.filter((c) => !c.summary.confirmed);
  const totals: ReportTotal[] = [
    { label: 'report.totalFreight', value: sum(cycles.map((c) => c.summary.freight)) },
    { label: 'report.totalExpenses', value: sum(cycles.map((c) => c.summary.totalExpenses)) },
  ];
  if (kind !== 'provisional') totals.push({ label: 'report.confirmedProfit', value: sum(confirmed.map((c) => c.summary.profit)), tone: 'good' });
  if (kind !== 'confirmed') totals.push({ label: 'report.provisionalProfit', value: sum(provisional.map((c) => c.summary.profit)), tone: 'muted' });
  return {
    kind,
    columns: [
      col('caseNo', 'fields.caseNo'), col('date', 'fields.date', 'date'), col('vehicle', 'fields.vehicle'), col('party', 'fields.party'),
      col('route', 'fields.route'), col('status', 'fields.status', 'status'), col('freight', 'fields.freight', 'money'),
      col('expenses', 'fields.totalExpenses', 'money'), col('profit', 'fields.profit', 'money'),
    ],
    rows: cycles.map((c) => ({
      caseNo: c.caseNo, date: c.date, vehicle: c.vehicle, party: c.partyName, route: c.route,
      status: `status.${c.summary.status}`, freight: c.summary.freight, expenses: c.summary.totalExpenses, profit: c.summary.profit,
    })),
    totals,
  };
}

/**
 * Per-trip row for the monthly vehicle sheet:
 * - Strictly outward station & outward broker (no return station / return broker names).
 * - First 3 expense entries shown as separate columns; everything below them goes into Trip expenses.
 */
function tripColumns(v: CaseView) {
  const st = sheetTotals(v);
  const out = v.adaOutward[0];
  const ret = v.adaReturn[0];
  const first3 = v.expenses.slice(0, 3);
  const exp1 = first3[0]?.amount ?? 0;
  const exp2 = first3[1]?.amount ?? 0;
  const exp3 = first3[2]?.amount ?? 0;
  const dieselEntry = v.expenses.find((e) => e.category.trim().toLowerCase().includes('diesel')) ?? first3[0];
  const litres = dieselEntry?.quantity ? (Number(dieselEntry.quantity.replace(/,/g, '')) || 0) : 0;
  return {
    outwardDate: v.outward?.trip_date ?? out?.entry_date ?? null,
    returnDate: v.returnLeg?.trip_date ?? ret?.entry_date ?? null,
    weight: [out?.weight ?? v.outward?.weight, ret?.weight ?? v.returnLeg?.weight].filter(Boolean).join(' / ') || null,
    station: v.outward?.to_place ?? out?.to_place ?? null,
    returnStation: v.returnLeg?.to_place ?? ret?.to_place ?? null,
    broker: v.outward?.party_name ?? out?.party_name ?? null,
    returnBroker: v.returnLeg?.party_name ?? ret?.party_name ?? null,
    market: st.outwardFreight,
    returnFreight: st.returnFreight,
    returnCommission: sum(v.adaReturn.map((a) => a.commission)),
    litres: litres ? String(litres) : null,
    exp1,
    exp2,
    exp3,
    // Everything from the 4th expense entry onward, plus counted bills.
    tripExp: st.expenses - exp1 - exp2 - exp3,
    profit: st.profit,
  };
}

/** The monthly costs the company always writes under its sheet, found in Bill Book line names. */
const fixedCosts = [
  { key: 'salary', match: /salary|salar|slary|tankhwa|تنخواہ/i },
  { key: 'tyre', match: /tyre|tire|ٹائر/i },
  { key: 'munshiyana', match: /munshi|منشی/i },
  { key: 'spare', match: /spare|part|پرزے|پرزہ/i },
  { key: 'trolley', match: /trol|trali|troli|rent|ٹرالی/i },
] as const;

/**
 * Trips laid out like the company's monthly sheet: going and return dates, weights, outward station,
 * outward broker, market and return freight, return commission, litres, first 3 expense entries
 * as separate columns, the rest of the trip expenses and the trip profit, with a totals row.
 */
export async function tripSheetReport(db: Db, cycles: CycleRow[], showVehicle: boolean): Promise<ReportResult> {
  const views = (await Promise.all(cycles.map((c) => getCaseView(db, c.caseId)))).filter((v): v is CaseView => v !== null);
  const rows = views
    .map((v, i) => ({ caseNo: cycles[i].caseNo, vehicle: cycles[i].vehicle, ...tripColumns(v) }))
    .sort((a, b) => (a.outwardDate ?? '').localeCompare(b.outwardDate ?? ''));

  const pickExpenseName = (idx: number) => {
    for (const v of views) {
      const name = v.expenses[idx]?.category?.trim();
      if (name) return name;
    }
    return undefined;
  };
  const exp1Text = pickExpenseName(0);
  const exp2Text = pickExpenseName(1);
  const exp3Text = pickExpenseName(2);
  const hasExp3 = rows.some((r) => r.exp3 !== 0) || Boolean(exp3Text);

  const litres = rows.reduce((n, r) => n + (Number(r.litres) || 0), 0);
  const exp1Sum = sum(rows.map((r) => r.exp1));
  const exp2Sum = sum(rows.map((r) => r.exp2));
  const exp3Sum = sum(rows.map((r) => r.exp3));
  const tripExpSum = sum(rows.map((r) => r.tripExp));

  const totals: ReportTotal[] = [
    { label: 'report.totalFreight', value: sum(rows.map((r) => r.market + r.returnFreight)) },
    { label: 'expenseType.diesel', text: exp1Text, value: exp1Sum },
    { label: 'expenseType.oil', text: exp2Text, value: exp2Sum },
    ...(hasExp3 ? [{ label: 'report.other', text: exp3Text, value: exp3Sum }] : []),
    { label: 'report.tripExpenses', value: tripExpSum },
    { label: 'report.grossProfit', value: sum(rows.map((r) => r.profit)), tone: 'good' },
  ];

  return {
    kind: 'vehicle',
    columns: [
      col('caseNo', 'fields.caseNo'), ...(showVehicle ? [col('vehicle', 'fields.vehicle')] : []),
      col('outwardDate', 'report.outwardDate', 'date'), col('returnDate', 'report.returnDate', 'date'),
      col('weight', 'fields.weight'), col('station', 'report.outwardStation'), col('returnStation', 'report.returnStation'), col('broker', 'trip.outwardBroker'), col('returnBroker', 'trip.returnBroker'),
      col('market', 'trip.market', 'money'), col('returnFreight', 'trip.returnLoad', 'money'), col('returnCommission', 'report.returnCommission', 'money'),
      col('litres', 'fields.litres'),
      col('exp1', 'expenseType.diesel', 'money', exp1Text),
      col('exp2', 'expenseType.oil', 'money', exp2Text),
      ...(hasExp3 ? [col('exp3', 'report.other', 'money', exp3Text)] : []),
      col('tripExp', 'report.tripExpenses', 'money'),
      col('profit', 'fields.profit', 'money'),
    ],
    rows,
    foot: {
      caseNo: 'report.footTotal', market: sum(rows.map((r) => r.market)), returnFreight: sum(rows.map((r) => r.returnFreight)),
      returnCommission: sum(rows.map((r) => r.returnCommission)), litres: litres ? String(litres) : null,
      exp1: exp1Sum, exp2: exp2Sum, ...(hasExp3 ? { exp3: exp3Sum } : {}),
      tripExp: tripExpSum, profit: sum(rows.map((r) => r.profit)),
    },
    totals,
  };
}

/**
 * One truck's month, as on the company's sheet: the trips, then the trips' total profit, the
 * monthly costs (editable custom rows on web, or fixed Bill Book / manual costs) and the bachat.
 */
async function vehicleReport(db: Db, filter: ReportFilter): Promise<ReportResult> {
  const cycles = await listCycles(db, { caseNo: filter.caseNo, vehicle: filter.vehicle, range: filter.range });
  const sheet = await tripSheetReport(db, cycles, !referenceKey(filter.vehicle));
  // Bills counted in a trip are already in that trip's profit.
  const bills = (await listBills(db, { range: filter.range, vehicle: filter.vehicle })).filter((b) => !b.count_in_profit);
  const fixed = new Map<string, number>(fixedCosts.map((c) => [c.key, 0]));
  const others = new Map<string, number>();
  for (const b of bills) {
    for (const l of b.lines) {
      const name = l.description.trim() || b.vendor;
      const known = fixedCosts.find((c) => c.match.test(name));
      if (known) {
        fixed.set(known.key, (fixed.get(known.key) ?? 0) + l.amount);
        continue;
      }
      const found = [...others.keys()].find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
      others.set(found, (others.get(found) ?? 0) + l.amount);
    }
  }

  const tripProfit = sum(sheet.rows.map((r) => Number(r.profit)));

  if (filter.manualCostRows) {
    const customTotals: ReportTotal[] = filter.manualCostRows
      .filter((r) => r.label.trim() !== '')
      .map((r) => {
        const value = r.amount ?? 0;
        const empty = Boolean(r.empty);
        return { label: '', text: r.label.trim(), value: -value, tone: 'bad', cost: true, empty };
      });
    const extraTotals: ReportTotal[] = [...others.entries()].map(([text, value]) => ({
      label: '', text, value: -value, tone: 'bad', cost: true,
    }));
    const costTotal = sum([...customTotals.map((x) => Math.abs(x.value)), ...extraTotals.map((x) => Math.abs(x.value))]);
    return {
      ...sheet,
      totals: [
        ...sheet.totals,
        ...customTotals,
        ...extraTotals,
        { label: 'report.bachat', value: tripProfit - costTotal, tone: tripProfit - costTotal < 0 ? 'bad' : 'good' },
      ],
    };
  }

  const manual = filter.manualCosts ?? {};
  const resolvedFixed = fixedCosts.map((c) => {
    const hasManual = Object.prototype.hasOwnProperty.call(manual, c.key);
    const mVal = manual[c.key];
    const billVal = fixed.get(c.key) ?? 0;
    const value = hasManual ? (mVal ?? 0) : billVal;
    const empty = hasManual && mVal === null;
    return { key: c.key, value, empty };
  });
  const costTotal = sum([...resolvedFixed.map((x) => x.value), ...others.values()]);
  return {
    ...sheet,
    totals: [
      ...sheet.totals,
      ...resolvedFixed.map(({ key, value, empty }): ReportTotal => ({ label: `report.costs.${key}`, value: -value, tone: 'bad', cost: true, empty })),
      ...[...others.entries()].map(([text, value]): ReportTotal => ({ label: '', text, value: -value, tone: 'bad', cost: true })),
      { label: 'report.bachat', value: tripProfit - costTotal, tone: tripProfit - costTotal < 0 ? 'bad' : 'good' },
    ],
  };
}

async function adaReport(db: Db, filter: ReportFilter): Promise<ReportResult> {
  const party = filter.party?.toLowerCase();
  const rows = (await listAda(db, { range: filter.range, vehicle: filter.vehicle, route: filter.route, direction: filter.direction })).filter(
    (a) => (!party || (a.party_name ?? '').toLowerCase().includes(party))
      && (!filter.caseNo || referenceKey(a.case_no).includes(referenceKey(filter.caseNo))),
  );
  const t = adaTotals(rows);
  return {
    kind: 'ada',
    columns: [
      col('caseNo', 'fields.caseNo'), col('direction', 'fields.direction', 'status'), col('date', 'fields.date', 'date'), col('vehicle', 'fields.vehicle'),
      col('party', 'fields.broker'), col('route', 'fields.route'), col('freight', 'fields.freightRate', 'money'), col('commission', 'fields.commission', 'money'),
      col('mt', 'fields.mt', 'money'), col('dihari', 'fields.dihariTotal', 'money'), col('due', 'fields.due', 'money'), col('received', 'fields.received', 'money'), col('balance', 'fields.balance', 'money'),
    ],
    rows: rows.map((a) => ({
      caseNo: a.case_no, direction: `direction.${a.direction}`, date: a.entry_date, vehicle: a.vehicle, party: a.party_name,
      route: [a.from_place, a.to_place].filter(Boolean).join(' - '),
      freight: a.freight_rate, commission: a.commission,
      // Signed, so a deducted M.T. or Dihari shows as minus and the row adds up to Total due.
      mt: a.mt_mode === 'deduct' ? -a.mt_amount : a.mt_amount, dihari: a.dihari_mode === 'deduct' ? -a.dihari_total : a.dihari_total, due: a.due, received: a.received, balance: a.balance,
    })),
    totals: [
      { label: 'fields.due', value: t.due },
      { label: 'fields.received', value: t.received, tone: 'good' },
      { label: 'fields.balance', value: t.balance, tone: 'bad' },
    ],
  };
}

async function partyReport(db: Db, filter: ReportFilter): Promise<ReportResult> {
  const term = filter.party?.toLowerCase();
  const parties = (await listParties(db)).filter((p) => !term || p.name.toLowerCase().includes(term));
  const rows: ReportRow[] = [];
  for (const p of parties) {
    const account = await partyAccount(db, p.id, { range: filter.range, caseNo: filter.caseNo });
    for (const e of account?.ledger ?? []) {
      rows.push({ party: p.name, date: e.date, caseNo: e.caseNo, entry: `ledger.${e.kind}`, source: `ledger.source_${e.source}`, amount: e.amount, note: e.note });
    }
  }
  return {
    kind: 'party',
    columns: [
      col('party', 'fields.party'), col('date', 'fields.date', 'date'), col('caseNo', 'fields.caseNo'), col('entry', 'fields.entryType', 'status'),
      col('source', 'fields.source', 'status'), col('amount', 'fields.amount', 'money'), col('note', 'fields.notes'),
    ],
    rows,
    // Outstanding is today's position, so it stays the same whatever dates are picked.
    totals: [
      { label: 'report.receivedAll', value: sum(parties.map((p) => p.received)), tone: 'good' },
      { label: 'fields.outstanding', value: sum(parties.map((p) => p.outstanding)), tone: 'bad' },
    ],
  };
}

async function billReport(db: Db, filter: ReportFilter): Promise<ReportResult> {
  const rows = await listBills(db, { range: filter.range, vehicle: filter.vehicle, caseNo: filter.caseNo, vendor: filter.party });
  return {
    kind: 'bills',
    columns: [
      col('date', 'fields.date', 'date'), col('vendor', 'fields.vendor'), col('vehicle', 'fields.vehicle'), col('caseNo', 'fields.caseNo'),
      col('items', 'fields.items'), col('total', 'fields.total', 'money'), col('paid', 'fields.paid', 'money'), col('balance', 'fields.balance', 'money'),
    ],
    rows: rows.map((b) => ({
      date: b.bill_date, vendor: b.vendor, vehicle: b.vehicle, caseNo: b.case_no,
      items: b.lines.map((l) => l.description).join(', '), total: b.total, paid: b.paid, balance: b.balance,
    })),
    totals: [
      { label: 'fields.total', value: sum(rows.map((b) => b.total)) },
      { label: 'fields.paid', value: sum(rows.map((b) => b.paid)), tone: 'good' },
      { label: 'fields.balance', value: sum(rows.map((b) => b.balance)), tone: 'bad' },
    ],
  };
}

async function insuranceReport(db: Db, filter: ReportFilter): Promise<ReportResult> {
  const rows = (await listInsurance(db, { search: filter.vehicle })).filter((i) => inRange(i.expiry_date, filter.range));
  return {
    kind: 'insurance',
    columns: [
      col('vehicle', 'fields.vehicle'), col('category', 'fields.insuranceType'), col('policyNo', 'fields.policyNo'),
      col('expiry', 'fields.expiry', 'date'), col('status', 'fields.status', 'status'),
    ],
    rows: rows.map((i) => ({ vehicle: i.vehicle, category: i.category, policyNo: i.policy_no, expiry: i.expiry_date, status: `insurance.${i.status}` })),
    totals: [],
  };
}

export function buildReport(db: Db, kind: ReportKind, filter: ReportFilter): Promise<ReportResult> {
  switch (kind) {
    case 'ada': return adaReport(db, filter);
    case 'party': return partyReport(db, filter);
    case 'bills': return billReport(db, filter);
    case 'insurance': return insuranceReport(db, filter);
    case 'vehicle': return vehicleReport(db, filter);
    default: return cycleReport(db, kind, filter);
  }
}
