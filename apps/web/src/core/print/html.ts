import { formatDate, localDay, today } from '../domain/dates';
import { formatPKR } from '../domain/money';
import { hasUrdu, type Lang, type Translate } from '../i18n';
import type { Company } from '../repo/settings';
import type { ReportResult } from '../repo/reports';

export type PrintSection =
  | { type: 'pairs'; title?: string; pairs: [string, string | null | undefined][] }
  | { type: 'table'; title?: string; head: string[]; rows: (string | null)[][]; numeric?: number[]; bold?: number[]; foot?: (string | null)[]; nowrap?: number[]; details?: boolean }
  /** A ruled sheet without a header row: label in the first column, values after it. */
  | { type: 'grid'; title?: string; rows: (string | null)[][]; numeric?: number[]; compact?: boolean }
  /** Totals sit in a box at the bottom right, as written under a paper sheet; the last line is the result. */
  | { type: 'totals'; title?: string; totals: [string, string][]; note?: string; compact?: boolean; firstBold?: boolean }
  | { type: 'note'; text: string };

/** Wide tables, such as the monthly vehicle sheet, print on a landscape page. */
/** `badge` renders as a dark pill next to the title (e.g. V# 1360); `aside` sits on the right of the title line. */
export type PrintDocument = { title: string; badge?: string; subtitle?: string; aside?: string; asideLabel?: string; sections: PrintSection[]; landscape?: boolean; fileName?: string };

export type PrintFonts = { latin?: string; latinBold?: string; urdu?: string; urduBold?: string };

const esc = (value: string | null | undefined) =>
  (value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const face = (family: string, weight: number, data?: string) =>
  data ? `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/ttf;base64,${data}) format('truetype');}` : '';

function section(s: PrintSection): string {
  const title = 'title' in s && s.title ? `<h2>${esc(s.title)}</h2>` : '';
  if (s.type === 'note') return `<p class="note">${esc(s.text)}</p>`;
  if (s.type === 'pairs') {
    const rows = s.pairs.filter(([, v]) => v).map(([k, v]) => `<div class="pair"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`);
    return `<section>${title}<div class="pairs">${rows.join('')}</div></section>`;
  }
  if (s.type === 'totals') {
    const rows = s.totals.map(([k, v], i) => {
      const cls = [i === s.totals.length - 1 ? 'result' : '', s.firstBold && i === 0 ? 'first-bold' : ''].filter(Boolean).join(' ');
      return `<tr class="${cls}"><th>${esc(k)}</th><td class="n">${esc(v)}</td></tr>`;
    });
    const table = `<table class="totals${s.compact ? ' compact' : ''}"><tbody>${rows.join('')}</tbody></table>`;
    if (s.note) {
      const lines = s.note.split('\n').filter(Boolean).map((l) => `<div>${esc(l)}</div>`).join('');
      return `<section class="totals-section">${title}<div class="totals-wrap with-note"><div class="totals-note">${lines}</div>${table}</div></section>`;
    }
    return `<section class="totals-section">${title}<div class="totals-wrap">${table}</div></section>`;
  }
  const num = new Set(s.numeric ?? []);
  const bold = new Set(s.type === 'table' ? s.bold ?? [] : []);
  const keep = new Set(s.type === 'table' ? s.nowrap ?? [] : []);
  const cls = (i: number) => [num.has(i) ? 'n' : '', bold.has(i) ? 'b' : '', keep.has(i) ? 'nw' : ''].join(' ').trim();
  const detailed = s.type === 'table' && s.details;
  const text = (c: string | null) => {
    if (!detailed || !c?.includes('\n')) return esc(c);
    const [first, ...rest] = c.split('\n');
    return `${esc(first)}${rest.filter(Boolean).map((l) => `<div class="sub">${esc(l)}</div>`).join('')}`;
  };
  const cells = (r: (string | null)[], tag: 'td' | 'th' = 'td') => r.map((c, i) => `<${tag} class="${cls(i)}">${text(c)}</${tag}>`).join('');
  if (s.type === 'grid') {
    return `<section>${title}<table class="grid${s.compact ? ' compact' : ''}"><tbody>${s.rows.map((r) => `<tr>${cells(r)}</tr>`).join('')}</tbody></table></section>`;
  }
  const head = s.head.map((h, i) => `<th class="${num.has(i) ? 'n' : ''}">${esc(h)}</th>`).join('');
  const body = s.rows.map((r) => `<tr>${cells(r)}</tr>`).join('');
  const foot = s.foot ? `<tfoot><tr>${cells(s.foot)}</tr></tfoot>` : '';
  return `<section>${title}<table class="sheet${s.head.length === 2 ? ' two' : ''}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></section>`;
}

/** Print layouts favour readability over matching the phone screen (SRS 09). */
export function renderDocument(doc: PrintDocument, company: Company, lang: Lang, t: Translate, fonts: PrintFonts = {}): string {
  const name = company.name?.trim() || t('app.name');
  const watermark = company.logo
    ? `<img class="wm-logo" src="${esc(company.logo)}" alt="" />`
    : `<div class="wm-text">${esc(name)}</div>`;
  const generated = `${esc(t('report.generatedOn'))}: ${formatDate(today())}`;
  const leftMeta = doc.aside
    ? `${doc.asideLabel ? `${esc(doc.asideLabel)}: ` : ''}${esc(doc.aside)}`
    : (doc.badge ? esc(doc.badge) : '');
  const rightMeta = company.phone ? `${lang === 'ur' ? 'موبائل' : 'Mobile'}: ${esc(company.phone)}` : '';
  return `<!DOCTYPE html>
<html lang="${lang}" dir="${lang === 'ur' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
${face('PrintLatin', 400, fonts.latin)}${face('PrintLatin', 700, fonts.latinBold)}
${face('PrintUrdu', 400, fonts.urdu)}${face('PrintUrdu', 700, fonts.urduBold)}
@page { size: A4${doc.landscape ? ' landscape' : ''}; margin: ${doc.landscape ? '9mm 7mm' : '14mm 12mm'}; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; }
body { font-family: ${lang === 'ur' ? `'PrintUrdu', 'PrintLatin'` : `'PrintLatin', 'Segoe UI', 'Inter', Arial`}, sans-serif; color: #0F172A; font-size: 10.5pt; line-height: ${lang === 'ur' ? 1.95 : 1.42}; -webkit-font-smoothing: antialiased; }
.wm { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; z-index: 0; pointer-events: none; }
.wm-logo { max-width: 42%; max-height: 32%; opacity: 0.04; }
.wm-text { font-size: 42pt; font-weight: 700; opacity: 0.022; transform: rotate(-24deg); text-align: center; line-height: 1.4; color: #64748B; }
main { position: relative; z-index: 1; }
header { border-bottom: 1.5pt solid #1E293B; padding: 0 0 9pt; margin-bottom: 12pt; }
.hdr-top { display: grid; grid-template-columns: 1fr auto 1fr; align-items: baseline; gap: 12pt; }
.hdr-left { font-size: 8.5pt; font-weight: 600; color: #475569; text-align: start; white-space: nowrap; }
.hdr-right { font-size: 8.5pt; font-weight: 600; color: #475569; text-align: end; white-space: nowrap; }
.company { font-size: 17pt; font-weight: 700; color: #0F172A; text-align: center; letter-spacing: 0.005em; line-height: 1.25; }
.contact { font-size: 8.4pt; color: #64748B; margin-top: 3pt; text-align: center; line-height: 1.4; }
.hdr-title { text-align: center; margin-top: 11pt; }
h1 { font-size: 13pt; font-weight: 600; margin: 0; padding: 0; background: none; border: none; color: #1E293B; letter-spacing: 0; text-transform: none; line-height: 1.3; }
.generated { font-size: 8.4pt; color: #64748B; margin-top: 3pt; text-align: center; line-height: 1.3; }
.subtitle { font-size: 8.8pt; color: #475569; margin-top: 2pt; text-align: center; }
h2 { font-size: 8.8pt; font-weight: 700; margin: 14pt 0 5pt; padding-bottom: 2.5pt; border-bottom: 0.75pt solid #CBD5E1; color: #0F172A; text-transform: uppercase; letter-spacing: 0.04em; break-after: avoid; page-break-after: avoid; }
section { margin-bottom: 8pt; }
.pairs { display: grid; grid-template-columns: 1fr 1fr; gap: 0 18pt; border-top: 0.75pt solid #8E939E; }
.pair { display: flex; justify-content: space-between; gap: 10pt; border-bottom: 0.75pt solid #8E939E; padding: 3pt 2pt; break-inside: avoid; }
.pair .k { color: #121412; font-weight: 700; text-transform: uppercase; font-size: 9.5pt; }
.pair .v { font-weight: 400; text-align: end; overflow-wrap: anywhere; }
/* Clean executive table styling: generous padding so text never touches borders. */
table { width: 100%; max-width: 100%; border-collapse: collapse; font-size: ${doc.landscape ? '6.9pt' : '9pt'}; font-variant-numeric: tabular-nums; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
table.sheet th.n { text-align: end; }
table.sheet th { text-align: start; background: #1E293B; color: #FFFFFF; font-weight: 700; text-transform: uppercase; letter-spacing: 0.035em; font-size: ${doc.landscape ? '6.6pt' : '7.8pt'}; padding: ${doc.landscape ? '5pt 3.5pt' : '6.5pt 7.5pt'}; border: 0.6pt solid #1E293B; line-height: 1.3; vertical-align: middle; }
table.sheet td { padding: ${doc.landscape ? '4.2pt 3.5pt' : '5.5pt 7pt'}; border: 0.6pt solid #E2E8F0; color: #1E293B; vertical-align: middle; line-height: 1.38; overflow-wrap: break-word; }
table.sheet tbody tr:nth-child(even) td { background: #F8FAFC; }
table.sheet td.nw, table.sheet th.nw { white-space: nowrap; }
table.sheet td.n { white-space: nowrap; text-align: end; }
table.sheet tfoot td { font-weight: 700; color: #0F172A; background: #EEF2F7; border-top: 1.2pt solid #334155; border-bottom: 1pt solid #334155; padding: ${doc.landscape ? '5pt 4pt' : '6pt 7pt'}; }
table.grid td { padding: 4pt 8pt; border: 0.75pt solid #8E939E; }
table.grid td:first-child { font-weight: 700; text-transform: uppercase; background: #EEEFF2; width: 22%; font-size: 9pt; }
table.grid.compact { width: auto; min-width: 0; border-collapse: collapse; }
table.grid.compact td { padding: 3pt 10pt 5pt; white-space: nowrap; border: 0.75pt solid #8E939E; }
table.grid.compact td:first-child { width: auto; background: #EEEFF2; font-weight: 700; text-transform: uppercase; font-size: 9pt; }
table.grid.compact td:last-child { width: auto; min-width: 32pt; text-align: center; font-weight: 700; }
.n { text-align: end; white-space: nowrap; }
.b { font-weight: 700; }
.nw { white-space: nowrap; }
/* Spacing letters apart breaks joined Urdu script. */
[dir=rtl] .company, [dir=rtl] h2, [dir=rtl] th, [dir=rtl] .k, [dir=rtl] .aside-label { letter-spacing: 0; }
.sub { font-size: 8.5pt; color: #4B5165; margin-top: 1.5pt; }
.totals-section { break-inside: avoid; page-break-inside: avoid; margin-top: 10pt; }
.totals-wrap { display: flex; flex-direction: column; align-items: flex-end; break-inside: avoid; margin-top: 6pt; }
.totals-wrap.with-note { flex-direction: row; justify-content: space-between; align-items: flex-start; gap: 18pt; margin-top: 6pt; }
.totals-note { font-size: 7.8pt; color: #334155; line-height: 1.65; max-width: 54%; background: #F8FAFC; border-left: 3pt solid #1E293B; padding: 9pt 12pt; border-radius: 3pt; }
table.totals { width: 58%; margin-top: 10pt; }
.totals-wrap.with-note table.totals { margin-top: 0; }
table.totals.compact { width: 38%; min-width: 235pt; border: 0.75pt solid #CBD5E1; }
table.totals th { width: 54%; text-align: start; text-transform: uppercase; letter-spacing: 0.02em; font-weight: 700; font-size: 8.2pt; color: #334155; padding: 5.5pt 8pt; border: 0.6pt solid #CBD5E1; background: #F8FAFC; line-height: 1.3; }
table.totals td { padding: 5.5pt 8pt; border: 0.6pt solid #CBD5E1; color: #0F172A; font-size: 8.8pt; line-height: 1.3; }
table.totals tr.first-bold td { font-weight: 700; }
table.totals tr.result th, table.totals tr.result td { border-top: 1.4pt solid #0F172A; font-size: 10pt; font-weight: 700; color: #0F172A; background: #EEF2F7; }
/* Two-column sheets: the amount column lines up with the grid's right column and the totals values. */
table.sheet.two td:last-child, table.sheet.two th:last-child, table.grid:not(.compact) td:last-child { width: 28%; }
.note { font-size: 9.5pt; color: #4B5165; }
</style></head><body>
<div class="wm">${watermark}</div>
<main>
<header>
<div class="hdr-top">
  <div class="hdr-left">${leftMeta}</div>
  <div class="company">${esc(name)}</div>
  <div class="hdr-right">${rightMeta}</div>
</div>
${company.address ? `<div class="contact">${esc(company.address)}</div>` : ''}
<div class="hdr-title">
  <h1>${esc(doc.title)}</h1>
  <div class="generated">${generated}</div>
  ${doc.subtitle ? `<div class="subtitle">${esc(doc.subtitle)}</div>` : ''}
</div>
</header>
${doc.sections.map(section).join('\n')}
</main></body></html>`;
}

export function needsUrduFont(doc: PrintDocument, company: Company, lang: Lang): boolean {
  return lang === 'ur' || hasUrdu(JSON.stringify(doc)) || hasUrdu(company.name) || hasUrdu(company.address);
}

const plainMoney = (paisa: number): string => {
  const abs = Math.abs(paisa);
  const fraction = abs % 100;
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${paisa < 0 ? '-' : ''}${whole}${fraction ? `.${String(fraction).padStart(2, '0')}` : ''}`;
};

const shortDate = (value: string | null | undefined): string => {
  if (!value) return '—';
  const [y, m, d] = localDay(value).split('-');
  return y && m && d ? `${Number(d)}-${Number(m)}-${y.slice(-2)}` : value;
};

const groupNum = (value: string | null | undefined): string => {
  if (!value) return '0';
  const n = Number(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? n.toLocaleString('en-US') : String(value);
};

export type ReportPrintOpts = { vehicle?: string; monthLabel?: string };

export function reportToDocument(report: ReportResult, title: string, subtitle: string, t: Translate, opts?: ReportPrintOpts): PrintDocument {
  if (report.kind === 'vehicle') {
    const labelMap: Record<string, string> = {
      outwardDate: 'fields.date',
      returnDate: 'report.returnDate',
      returnFreight: 'report.shortReturn',
      tripExp: 'report.shortTripExp',
      profit: 'report.shortProfit',
    };
    const cols = report.columns;
    const numeric = cols.flatMap((c, i) => (c.type === 'money' ? [i] : []));
    const bold = cols.flatMap((c, i) => (c.key === 'profit' ? [i] : []));
    const nowrap = cols.flatMap((c, i) => (c.type === 'date' || c.key === 'vehicle' || c.key === 'profit' ? [i] : []));
    const rows = report.rows.map((row) => cols.map((c) => {
      const val = row[c.key];
      if (c.type === 'money') return plainMoney(Number(val ?? 0));
      if (c.type === 'date') return shortDate(val as string | null);
      if (c.key === 'weight' && typeof val === 'string') return val.replace(/\s*\/\s*/g, ' / ');
      return val === null || val === undefined || val === '' ? '—' : String(val);
    }));
    const gross = report.totals.find((x) => x.label === 'report.grossProfit')?.value ?? 0;
    const profitRowLabel = 'Net Profit';
    const bachat = report.totals.find((x) => x.label === 'report.bachat')?.value ?? 0;
    const costs = report.totals.filter((x) => x.cost || x.label === '');
    const totals: [string, string][] = [
      [profitRowLabel, plainMoney(gross)],
      ...costs.map((x): [string, string] => [x.text ?? t(x.label), x.empty ? '—' : plainMoney(Math.abs(x.value))]),
      ['Net Profit (Final)', plainMoney(bachat)],
    ];
    const note = `Trip Net Profit = Market + Return − Diesel − Oil − Trip Expenses\nFinal Net Profit = Net Profit − Monthly Costs (Salary, Tyre, Munshiyana, Spare Parts, etc.)`;
    const badge = opts?.vehicle ? `${t('report.vehicleLabel')} ${opts.vehicle}` : undefined;
    return {
      title: t('report.monthlyReport'),
      badge,
      asideLabel: opts?.monthLabel ? t('report.monthLabel') : undefined,
      aside: opts?.monthLabel,
      sections: [
        { type: 'table', head: cols.map((c) => c.text ?? t(labelMap[c.key] ?? c.label)), rows, numeric, bold, nowrap },
        { type: 'totals', totals, note, compact: true, firstBold: true },
      ],
      landscape: true,
    };
  }

  const numeric = report.columns.flatMap((c, i) => (c.type === 'money' ? [i] : []));
  const show = (c: ReportResult['columns'][number], value: string | number | null | undefined) => {
    if (value === null || value === undefined || value === '') return '';
    if (c.type === 'money') return formatPKR(Number(value));
    if (c.type === 'date') return formatDate(value as string);
    if (c.type === 'status') return t(String(value));
    return String(value);
  };
  const sections: PrintSection[] = [{
    type: 'table', numeric,
    // Dates and references stay on one line, as in the sheet.
    nowrap: report.columns.flatMap((c, i) => (c.type === 'date' || c.key === 'caseNo' || c.key === 'vehicle' ? [i] : [])),
    head: report.columns.map((c) => c.text ?? t(c.label)),
    rows: report.rows.map((row) => report.columns.map((c) => (c.type === 'money' ? formatPKR(Number(row[c.key] ?? 0)) : show(c, row[c.key])))),
    foot: report.foot ? report.columns.map((c, i) => (i === 0 && typeof report.foot?.[c.key] === 'string' ? t(String(report.foot[c.key])) : show(c, report.foot?.[c.key]))) : undefined,
  }];
  if (report.totals.length) sections.push({ type: 'totals', totals: report.totals.map((x) => [x.text ?? t(x.label), formatPKR(x.value)]) });
  return { title, subtitle, sections, landscape: report.columns.length > 9 };
}
