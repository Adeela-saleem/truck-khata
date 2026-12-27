import { newId, type Db } from '../db/core';

export type PartnerLedger = {
  id: string;
  name: string;
  vehicle: string | null;
  default_split: number;
  opening_balance: number;
  notes: string | null;
  created_at: string;
};

export type PartnerEntryKind = 'profit_share' | 'payment' | 'adjustment';

export type PartnerEntry = {
  id: string;
  ledger_id: string;
  kind: PartnerEntryKind;
  entry_date: string;
  period_label: string | null;
  net_profit: number;
  split_pct: number;
  share_amount: number;
  paid_amount: number;
  notes: string | null;
  created_at: string;
};

export type PartnerEntryWithBalance = PartnerEntry & {
  running_balance: number;
};

export type PartnerLedgerSummary = {
  ledger: PartnerLedger;
  entries: PartnerEntryWithBalance[];
  total_net_profit: number;
  total_share: number;
  total_paid: number;
  remaining_balance: number;
};

export async function listPartnerLedgers(db: Db): Promise<PartnerLedger[]> {
  return db.all<PartnerLedger>('SELECT * FROM partner_ledgers ORDER BY created_at DESC');
}

export async function createPartnerLedger(
  db: Db,
  input: { name: string; vehicle?: string; defaultSplit: number; openingBalance: number; notes?: string },
): Promise<PartnerLedger> {
  const row: PartnerLedger = {
    id: newId(),
    name: input.name.trim(),
    vehicle: input.vehicle?.trim().toUpperCase() || null,
    default_split: Math.max(0, Math.min(100, Math.round(input.defaultSplit))),
    opening_balance: Math.round(input.openingBalance),
    notes: input.notes?.trim() || null,
    created_at: new Date().toISOString(),
  };
  await db.run(
    'INSERT INTO partner_ledgers (id, name, vehicle, default_split, opening_balance, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.name, row.vehicle, row.default_split, row.opening_balance, row.notes, row.created_at],
  );
  return row;
}

export async function updatePartnerLedger(
  db: Db,
  id: string,
  input: { name: string; vehicle?: string; defaultSplit: number; openingBalance: number; notes?: string },
): Promise<void> {
  await db.run(
    'UPDATE partner_ledgers SET name = ?, vehicle = ?, default_split = ?, opening_balance = ?, notes = ? WHERE id = ?',
    [
      input.name.trim(),
      input.vehicle?.trim().toUpperCase() || null,
      Math.max(0, Math.min(100, Math.round(input.defaultSplit))),
      Math.round(input.openingBalance),
      input.notes?.trim() || null,
      id,
    ],
  );
}

export async function deletePartnerLedger(db: Db, id: string): Promise<void> {
  await db.run('DELETE FROM partner_ledgers WHERE id = ?', [id]);
}

export async function addPartnerProfitShare(
  db: Db,
  input: {
    ledgerId: string;
    entryDate: string;
    periodLabel: string;
    netProfit: number;
    splitPct: number;
    notes?: string;
  },
): Promise<void> {
  const pct = Math.max(0, Math.min(100, Math.round(input.splitPct)));
  const share = Math.round((input.netProfit * pct) / 100);
  await db.run(
    `INSERT INTO partner_entries (id, ledger_id, kind, entry_date, period_label, net_profit, split_pct, share_amount, paid_amount, notes, created_at)
     VALUES (?, ?, 'profit_share', ?, ?, ?, ?, ?, 0, ?, ?)`,
    [newId(), input.ledgerId, input.entryDate, input.periodLabel.trim() || null, Math.round(input.netProfit), pct, share, input.notes?.trim() || null, new Date().toISOString()],
  );
}

export async function addPartnerPayment(
  db: Db,
  input: { ledgerId: string; entryDate: string; paidAmount: number; notes?: string },
): Promise<void> {
  await db.run(
    `INSERT INTO partner_entries (id, ledger_id, kind, entry_date, period_label, net_profit, split_pct, share_amount, paid_amount, notes, created_at)
     VALUES (?, ?, 'payment', ?, NULL, 0, 0, 0, ?, ?, ?)`,
    [newId(), input.ledgerId, input.entryDate, Math.round(input.paidAmount), input.notes?.trim() || null, new Date().toISOString()],
  );
}

export async function deletePartnerEntry(db: Db, id: string): Promise<void> {
  await db.run('DELETE FROM partner_entries WHERE id = ?', [id]);
}

export async function getPartnerLedgerSummary(db: Db, ledgerId: string): Promise<PartnerLedgerSummary | null> {
  const ledger = await db.get<PartnerLedger>('SELECT * FROM partner_ledgers WHERE id = ?', [ledgerId]);
  if (!ledger) return null;
  const rows = await db.all<PartnerEntry>(
    'SELECT * FROM partner_entries WHERE ledger_id = ? ORDER BY entry_date ASC, created_at ASC',
    [ledgerId],
  );
  let balance = ledger.opening_balance;
  let totalNet = 0;
  let totalShare = 0;
  let totalPaid = 0;
  const entries: PartnerEntryWithBalance[] = rows.map((e) => {
    totalNet += e.net_profit;
    totalShare += e.share_amount;
    totalPaid += e.paid_amount;
    balance = balance + e.share_amount - e.paid_amount;
    return { ...e, running_balance: balance };
  });
  return {
    ledger,
    entries,
    total_net_profit: totalNet,
    total_share: totalShare,
    total_paid: totalPaid,
    remaining_balance: balance,
  };
}

export async function updatePartnerEntry(
  db: Db,
  id: string,
  input: {
    entryDate: string;
    periodLabel: string | null;
    netProfit: number;
    splitPct: number;
    shareAmount: number;
    paidAmount: number;
    notes: string | null;
  },
): Promise<void> {
  await db.run(
    `UPDATE partner_entries
     SET entry_date = ?, period_label = ?, net_profit = ?, split_pct = ?, share_amount = ?, paid_amount = ?, notes = ?
     WHERE id = ?`,
    [
      input.entryDate,
      input.periodLabel?.trim() || null,
      Math.round(input.netProfit),
      Math.max(0, Math.min(100, Math.round(input.splitPct))),
      Math.round(input.shareAmount),
      Math.round(input.paidAmount),
      input.notes?.trim() || null,
      id,
    ],
  );
}
