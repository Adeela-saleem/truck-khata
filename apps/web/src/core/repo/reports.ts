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

const fmtAmt = (paisa: number) => {
  const abs = Math.abs(paisa);
  const frac = abs % 100;
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${paisa < 0 ? '-' : ''}${whole}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`;
};

const isDieselCat = (name: string) => /diesel|ڈیزل/i.test(name);
const isOilCat = (name: string) => /oil|mobil|lubricant|آئل/i.test(name);
const isVoucherCat = (name: string) => /voucher|vouch|واؤچر/i.test(name);

/**
 * Per-trip row for the monthly vehicle sheet:
 * - Fixed cost columns: Diesel (shows e.g. 5L = Rs 1,000), Oil, Voucher.
 * - Everything else goes under Other Expense (Name = Rs).
 * - Explicitly shows Total Freight & Total Expenses before Net Profit (no double-counting!).
 */
function tripColumns(v: CaseView) {
  const st = sheetTotals(v);
  const out = v.adaOutward[0];
  const ret = v.adaReturn[0];
  const dieselRows = v.expenses.filter((e) => isDieselCat(e.category));
  const oilRows = v.expenses.filter((e) => !isDieselCat(e.category) && isOilCat(e.category));
  const voucherRows = v.expenses.filter((e) => !isDieselCat(e.category) && !isOilCat(e.category) && isVoucherCat(e.category));
  const otherRows = v.expenses.filter((e) => !isDieselCat(e.category) && !isOilCat(e.category) && !isVoucherCat(e.category));

  const dieselAmt = sum(dieselRows.map((e) => e.amount));
  const dieselLitres = dieselRows.reduce((n, e) => n + (Number(String(e.quantity ?? '').replace(/,/g, '')) || 0), 0);
  const oilAmt = sum(oilRows.map((e) => e.amount));
  const voucherAmt = sum(voucherRows.map((e) => e.amount));
  const otherAmt = sum(otherRows.map((e) => e.amount));
  const totalFreight = st.outwardFreight + st.returnFreight;

  const dieselText = dieselLitres > 0
    ? `${dieselLitres.toLocaleString('en-US')}L = Rs ${fmtAmt(dieselAmt)}`
    : (dieselAmt > 0 ? `Rs ${fmtAmt(dieselAmt)}` : '—');
  const otherText = otherRows.length
    ? otherRows.map((e) => `${e.category.trim() || 'Other'} = Rs ${fmtAmt(e.amount)}`).join(', ')
    : '—';

  const outFrom = (v.outward?.from_place ?? out?.from_place ?? '').trim();
  const outTo = (v.outward?.to_place ?? out?.to_place ?? '').trim();
  const retFrom = (v.returnLeg?.from_place ?? ret?.from_place ?? '').trim();
  const retTo = (v.returnLeg?.to_place ?? ret?.to_place ?? '').trim();
  const outStationText = outFrom && outTo ? `${outFrom} -> ${outTo}` : (outTo || outFrom || null);
  const retStationText = retFrom && retTo ? `${retFrom} -> ${retTo}` : (retTo || retFrom || null);

  const outBroker = (v.outward?.party_name ?? out?.party_name ?? '').trim();
  const retBroker = (v.returnLeg?.party_name ?? ret?.party_name ?? '').trim();
  const marketText = outBroker ? `${outBroker} - ${fmtAmt(st.outwardFreight)}` : fmtAmt(st.outwardFreight);
  const returnText = retBroker ? `${retBroker} - ${fmtAmt(st.returnFreight)}` : fmtAmt(st.returnFreight);

  return {
    outwardDate: v.outward?.trip_date ?? out?.entry_date ?? null,
    returnDate: v.returnLeg?.trip_date ?? ret?.entry_date ?? null,
    weight: (() => { const ow = (out?.weight ?? v.outward?.weight ?? '').trim(); const rw = (ret?.weight ?? v.returnLeg?.weight ?? '').trim(); if (ow && rw) return `${ow} / ${rw}`; if (ow) return `${ow} / —`; if (rw) return `— / ${rw}`; return null; })(),
    station: outStationText,
    returnStation: retStationText,
    market: st.outwardFreight,
    returnFreight: st.returnFreight,
    marketText,
    returnText,
    dieselAmt,
    dieselLitres,
    dieselText,
    totalFreight,
    oilAmt,
    voucherAmt,
    otherAmt,
    otherText,
    tripExp: st.expenses,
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

  const freightSum = sum(rows.map((r) => r.totalFreight));
  const dieselSum = sum(rows.map((r) => r.dieselAmt));
  const oilSum = sum(rows.map((r) => r.oilAmt));
  const voucherSum = sum(rows.map((r) => r.voucherAmt));
  const otherSum = sum(rows.map((r) => r.otherAmt));
  const hasOther = rows.some((r) => r.otherAmt > 0 || r.otherText !== '—');
  const tripExpSum = sum(rows.map((r) => r.tripExp));

  const totals: ReportTotal[] = [
    { label: 'report.totalFreight', text: 'Total Freight', value: freightSum },
    { label: 'expenseType.diesel', text: 'Diesel', value: dieselSum },
    { label: 'expenseType.oil', text: 'Oil', value: oilSum },
    { label: 'report.voucher', text: 'Voucher', value: voucherSum },
    ...(hasOther ? [{ label: 'report.other', text: 'Other Expense', value: otherSum }] : []),
    { label: 'report.totalExpenses', text: 'Total Expenses', value: tripExpSum },
    { label: 'report.grossProfit', text: 'Net Profit', value: sum(rows.map((r) => r.profit)), tone: 'good' },
  ];

  return {
    kind: 'vehicle',
    columns: [
      col('caseNo', 'fields.caseNo'), ...(showVehicle ? [col('vehicle', 'fields.vehicle')] : []),
      col('outwardDate', 'fields.date', 'date', 'Date'),
      col('returnDate', 'report.returnDate', 'date', 'Return Date'),
      col('weight', 'fields.weight'),
      col('station', 'report.outwardStation'),
      col('returnStation', 'report.returnStation'),
      col('marketText', 'trip.market', 'text', 'Market'),
      col('returnText', 'trip.returnLoad', 'text', 'Return'),
      col('totalFreight', 'report.totalFreight', 'money', 'Total Freight'),
      col('dieselText', 'expenseType.diesel', 'text', 'Diesel'),
      col('oilAmt', 'expenseType.oil', 'money', 'Oil'),
      col('voucherAmt', 'report.voucher', 'money', 'Voucher'),
      ...(hasOther ? [col('otherText', 'report.other', 'text', 'Other Expense')] : []),
      col('tripExp', 'report.totalExpenses', 'money', 'Total Expenses'),
      col('profit', 'fields.profit', 'money', 'Net Profit'),
    ],
    rows,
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
