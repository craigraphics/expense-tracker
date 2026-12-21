import { describe, it, expect } from 'vitest';
import { verifyBearerToken } from './auth';
import {
  InMemoryInboxRepository,
  InboxService,
} from './inboxService';

const makeFixture = () => {
  const repo = new InMemoryInboxRepository({
    '2026-12-2': {
      bankBalance: 2000,
      expenses: [
        { id: 100, desc: 'Rent', amount: 1200, category: 'Housing', paid: true },
        { id: 101, desc: 'Internet', amount: 80, category: 'Utilities', paid: false },
      ],
    },
  });
  const service = new InboxService(repo, () => new Date('2026-12-20T18:00:00Z'));
  return { repo, service };
};

describe('verifyBearerToken', () => {
  it('accepts matching Bearer secret and rejects wrong/missing tokens', () => {
    expect(verifyBearerToken('Bearer super-secret', 'super-secret')).toBe(true);
    expect(verifyBearerToken('Bearer wrong', 'super-secret')).toBe(false);
    expect(verifyBearerToken('Basic super-secret', 'super-secret')).toBe(false);
    expect(verifyBearerToken(undefined, 'super-secret')).toBe(false);
    expect(verifyBearerToken('Bearer super-secret', '')).toBe(false);
    expect(verifyBearerToken('Bearer super-secret', undefined)).toBe(false);
  });
});

describe('InboxService', () => {
  it('adds an expense with paid=false and never alters bankBalance or existing paid flags', async () => {
    const { repo, service } = makeFixture();
    const res = await service.addExpense({
      source: 'telegram',
      messageId: '42',
      periodId: '2026-12-2',
      desc: 'Groceries',
      amount: 42,
      category: 'Food',
    });

    expect(res.status).toBe('created');
    expect(res.receipt.expense).toMatchObject({
      desc: 'Groceries',
      amount: 42,
      category: 'Food',
      paid: false,
    });
    expect(res.summary.bankBalance).toBe(2000);
    expect(res.summary.totalPlanned).toBe(1322);
    expect(res.summary.leftOver).toBe(678);
    expect(res.summary.stillToPay).toBe(122);

    const saved = await repo.getPeriod('2026-12-2');
    expect(saved?.bankBalance).toBe(2000);
    expect(saved?.expenses.find((e) => e.id === 100)?.paid).toBe(true);
    expect(saved?.expenses.find((e) => e.id === 101)?.paid).toBe(false);
  });

  it('deduplicates repeated deliveries with the same source and messageId', async () => {
    const { repo, service } = makeFixture();
    const first = await service.addExpense({
      source: 'telegram',
      messageId: 'dup-1',
      periodId: '2026-12-2',
      desc: 'Groceries',
      amount: 42,
      category: 'Food',
    });
    const second = await service.addExpense({
      source: 'telegram',
      messageId: 'dup-1',
      periodId: '2026-12-2',
      desc: 'Groceries',
      amount: 42,
      category: 'Food',
    });

    expect(first.status).toBe('created');
    expect(second.status).toBe('duplicate');
    expect(second.receipt.expenseId).toBe(first.receipt.expenseId);

    const saved = await repo.getPeriod('2026-12-2');
    expect(saved?.expenses).toHaveLength(3);
  });

  it('never creates a missing period and fails with PERIOD_NOT_FOUND', async () => {
    const { repo, service } = makeFixture();
    await expect(
      service.addExpense({
        source: 'telegram',
        messageId: '99',
        periodId: '2027-1-1',
        desc: 'Coffee',
        amount: 5.5,
        category: 'Food',
      })
    ).rejects.toMatchObject({
      status: 404,
      code: 'PERIOD_NOT_FOUND',
    });

    expect(await repo.getPeriod('2027-1-1')).toBeNull();
  });

  it('rejects categories that do not exist in the tracker', async () => {
    const { service } = makeFixture();
    await expect(
      service.addExpense({
        source: 'telegram',
        messageId: 'cat-bad',
        periodId: '2026-12-2',
        desc: 'Groceries',
        amount: 42,
        category: 'Groceries',
      })
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_INPUT',
    });
  });

  it('undo removes ONLY the entry created by that messageId', async () => {
    const { repo, service } = makeFixture();
    const added1 = await service.addExpense({
      source: 'telegram',
      messageId: 'msg-1',
      periodId: '2026-12-2',
      desc: 'Groceries',
      amount: 42,
      category: 'Food',
    });
    const added2 = await service.addExpense({
      source: 'telegram',
      messageId: 'msg-2',
      periodId: '2026-12-2',
      desc: 'Uber',
      amount: 18.5,
      category: 'Transport',
    });

    const undone = await service.undoExpense({ source: 'telegram', messageId: 'msg-1' });
    expect(undone.status).toBe('undone');
    expect(undone.summary?.totalPlanned).toBe(1298.5);

    const saved = await repo.getPeriod('2026-12-2');
    expect(saved?.expenses.map((e) => e.id)).toEqual([100, 101, added2.receipt.expenseId]);
    expect(saved?.expenses.some((e) => e.id === added1.receipt.expenseId)).toBe(false);

    // Second undo is idempotent
    const secondUndo = await service.undoExpense({ source: 'telegram', messageId: 'msg-1' });
    expect(secondUndo.status).toBe('already_undone');
  });

  it('updates ONLY the category of the expense created by that messageId', async () => {
    const { repo, service } = makeFixture();
    const added = await service.addExpense({
      source: 'telegram',
      messageId: 'msg-cat',
      periodId: '2026-12-2',
      desc: 'CVS',
      amount: 24,
      category: 'Other',
    });

    const updated = await service.updateExpenseCategory({
      source: 'telegram',
      messageId: 'msg-cat',
      category: 'Health',
    });
    expect(updated.status).toBe('updated');
    expect(updated.receipt.expense.category).toBe('Health');

    const saved = await repo.getPeriod('2026-12-2');
    const target = saved?.expenses.find((e) => e.id === added.receipt.expenseId);
    expect(target).toMatchObject({ desc: 'CVS', amount: 24, category: 'Health', paid: false });
  });

  it('returns canonical period summary and valid categories', async () => {
    const { service } = makeFixture();
    const res = await service.getPeriodSummary('2026-12-2');
    expect(res.summary.label).toBe('Dec 2nd 2026');
    expect(res.summary.leftOver).toBe(720);
    expect(res.summary.stillToPay).toBe(80);
    expect(res.categories).toContain('Food');
    expect(res.categories).toContain('Debt/Payments');
  });
});
