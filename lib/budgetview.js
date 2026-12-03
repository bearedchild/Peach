import { personalSpendByCategory, categoryStatus } from './budget.js';
import { CHANDA_DEFAULT_ITEMS } from './chanda.js';
import { sum } from './money.js';

// Starting categories for a brand-new account. `planned` = starting monthly budget in cents.
// The planned amounts add up to $600.00 (the allowance): every dollar has a job.
export const DEFAULT_CATEGORIES = [
  { name: 'Groceries', planned: 25000 },
  { name: 'Eating out', planned: 2500 },
  { name: 'Entertainment', planned: 3500, children: ['Electronics', 'Gaming', 'Movies'] },
  { name: 'Health / Pharmacy' },
  { name: 'Chanda / Gifts', kind: 'chanda', planned: 7600, children: [...CHANDA_DEFAULT_ITEMS.map((i) => i.name), 'Gifts'] },
  { name: 'Personal subscriptions' },
  { name: 'Fees', planned: 4316 },
  { name: 'Savings', kind: 'savings', planned: 15000 },
  { name: 'Phone' }, { name: 'Internet' }, { name: 'Subscriptions' }, { name: 'Car fuel' },
  { name: 'Rent', kind: 'rent' },
  { name: 'Other', planned: 2084 },
];

/** Budget for a category in a calendar month: the latest plan row on or before that month, else 0. */
export function plannedFor(plans, categoryId, monthKey) {
  const upTo = `${monthKey}-01`;
  const row = plans.filter((p) => p.category_id === categoryId && p.month <= upTo).sort((a, b) => b.month.localeCompare(a.month))[0];
  return row ? row.planned_cents : 0;
}

/**
 * Money moved into savings accounts during the month (net of withdrawals back out).
 * Transfers between two savings accounts do not count. txns/accounts are raw database rows.
 */
export function savingsMoved(txns, accounts, monthKey) {
  const type = Object.fromEntries(accounts.map((a) => [a.id, a.type]));
  const groups = {};
  for (const t of txns) if (t.kind === 'transfer' && t.date.startsWith(monthKey)) (groups[t.transfer_group_id] ??= []).push(t);
  let net = 0;
  for (const legs of Object.values(groups)) {
    const inn = legs.find((l) => l.amount_cents > 0), out = legs.find((l) => l.amount_cents < 0);
    if (!inn || !out) continue;
    const it = type[inn.account_id], ot = type[out.account_id];
    if (it === 'savings' && ot !== 'savings') net += inn.amount_cents;
    else if (ot === 'savings' && it !== 'savings') net -= inn.amount_cents;
  }
  return Math.max(0, net);
}

/**
 * Everything the Budget page shows for one calendar month.
 * categories/plans/txns/accounts: raw rows. lines: expense lines { id, date, amountCents, categoryId, budget, eligible, exception }.
 * Spending is the personal cost only (reimbursable parts and rent are excluded) and sub-categories roll up to their parent.
 */
export function buildBudget({ categories, plans, lines, txns, accounts, rules, monthKey, allowanceCents, warnAt = 0.9 }) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const topOf = (id) => { const c = byId.get(id); return c ? (c.parent_id ?? c.id) : null; };
  const rentIds = categories.filter((c) => c.kind === 'rent' || byId.get(c.parent_id)?.kind === 'rent').map((c) => c.id);
  const spend = personalSpendByCategory(lines, monthKey, rules, { earmarkedCategoryIds: rentIds });

  const spentByTop = {};
  let uncategorizedCents = 0;
  for (const [cid, v] of Object.entries(spend.byCategory)) {
    const top = topOf(cid);
    if (top) spentByTop[top] = (spentByTop[top] ?? 0) + v.personalCents; else uncategorizedCents += v.personalCents;
  }

  const tops = categories.filter((c) => !c.parent_id && !c.archived_at && c.kind !== 'rent')
    .sort((a, b) => ((a.sort_order ?? 0) - (b.sort_order ?? 0)) || a.name.localeCompare(b.name));
  const moved = savingsMoved(txns, accounts, monthKey);

  const all = tops.map((c) => {
    const isSavings = c.kind === 'savings';
    const plannedCents = plannedFor(plans, c.id, monthKey);
    const spentCents = isSavings ? moved : (spentByTop[c.id] ?? 0);
    return { id: c.id, name: c.name, isSavings, plannedCents, spentCents };
  });

  const rows = all.filter((r) => r.plannedCents > 0).map((r) => {
    const leftCents = r.plannedCents - r.spentCents;
    const percentUsed = (r.spentCents / r.plannedCents) * 100;
    let status;
    if (r.isSavings) status = r.spentCents >= r.plannedCents ? { state: 'ok', icon: '✓', label: 'Goal met' } : { state: 'warning', icon: '◐', label: 'Still to save' };
    else { const s = categoryStatus(r.plannedCents, r.spentCents, { warnAt }); status = { state: s.state, icon: s.icon, label: s.label }; }
    return { ...r, leftCents, percentUsed, status };
  });

  const unbudgeted = all.filter((r) => r.plannedCents === 0 && !r.isSavings).map((r) => ({ id: r.id, name: r.name, spentCents: r.spentCents }));
  if (uncategorizedCents > 0) unbudgeted.push({ id: null, name: 'Uncategorized', spentCents: uncategorizedCents });

  const plannedCents = sum(rows.map((r) => r.plannedCents));
  const spentCents = sum(all.map((r) => r.spentCents)) + uncategorizedCents;
  const unassignedCents = (allowanceCents ?? 0) - plannedCents;
  return {
    rows, unbudgeted,
    editable: all.map((r) => ({ id: r.id, name: r.name, plannedCents: r.plannedCents })),
    plannedCents, spentCents, leftCents: plannedCents - spentCents,
    unbudgetedSpentCents: sum(unbudgeted.map((u) => u.spentCents)),
    zeroBased: { allowanceCents: allowanceCents ?? 0, unassignedCents,
      state: unassignedCents === 0 ? 'zero_based' : unassignedCents > 0 ? 'unassigned' : 'over_assigned' },
    planSlices: [...rows].sort((a, b) => b.plannedCents - a.plannedCents).map((r) => ({ name: r.name, cents: r.plannedCents })),
    spentSlices: all.filter((r) => r.spentCents > 0).sort((a, b) => b.spentCents - a.spentCents)
      .map((r) => ({ name: r.isSavings ? `${r.name} (moved)` : r.name, cents: r.spentCents }))
      .concat(uncategorizedCents > 0 ? [{ name: 'Uncategorized', cents: uncategorizedCents }] : []),
  };
}
