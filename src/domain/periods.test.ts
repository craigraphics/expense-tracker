import { describe, it, expect } from 'vitest';
import {
  buildNewExpense,
  computePeriodSummary,
  getPeriodIdForTimezone,
  isValidExpenseCategory,
  validateExpenseInput,
} from './periods';

describe('validateExpenseInput', () => {
  it('accepts valid expense input and rounds to cents', () => {
    const result = validateExpenseInput({
      desc: '  Trader Joe’s groceries  ',
      amount: 42.556,
      category: 'Food',
    });
    expect(result).toEqual({
      ok: true,
      value: {
        desc: 'Trader Joe’s groceries',
        amount: 42.56,
        category: 'Food',
      },
    });
  });

  it('rejects unknown categories', () => {
    const result = validateExpenseInput({
      desc: 'Groceries',
      amount: 42,
      category: 'Groceries',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects missing/invalid amounts and overly long descriptions', () => {
    expect(validateExpenseInput({ desc: '', amount: 10, category: 'Food' }).ok).toBe(false);
    expect(validateExpenseInput({ desc: 'a'.repeat(101), amount: 10, category: 'Food' }).ok).toBe(false);
    expect(validateExpenseInput({ desc: 'Coffee', amount: 0, category: 'Food' }).ok).toBe(false);
    expect(validateExpenseInput({ desc: 'Coffee', amount: -5, category: 'Food' }).ok).toBe(false);
    expect(validateExpenseInput({ desc: 'House', amount: 1_000_000, category: 'Housing' }).ok).toBe(false);
  });
});

describe('buildNewExpense', () => {
  it('creates an unpaid expense with rounded cents', () => {
    const expense = buildNewExpense(
      { desc: 'Groceries', amount: 42.1, category: 'Food' },
      123456
    );
    expect(expense).toEqual({
      id: 123456,
      desc: 'Groceries',
      amount: 42.1,
      category: 'Food',
      paid: false,
    });
  });
});

describe('computePeriodSummary', () => {
  it('computes leftOver, stillToPay, savings, and counts accurately', () => {
    const summary = computePeriodSummary('2026-12-2', {
      bankBalance: 2500,
      expenses: [
        { id: 1, desc: 'Rent', amount: 1500, category: 'Housing', paid: true },
        { id: 2, desc: 'Groceries', amount: 42.5, category: 'Food', paid: false },
        { id: 3, desc: 'Emergency fund', amount: 200, category: 'Savings', paid: false },
      ],
    });
    expect(summary).toEqual({
      periodId: '2026-12-2',
      label: 'Dec 2nd 2026',
      title: 'December · 2nd half',
      dateRange: 'Dec 16 – 31, 2026',
      bankBalance: 2500,
      totalPlanned: 1742.5,
      leftOver: 757.5,
      paidAmount: 1500,
      stillToPay: 242.5,
      savings: 200,
      paidCount: 1,
      count: 3,
    });
  });
});

describe('getPeriodIdForTimezone', () => {
  it('keeps late-night Pacific 15th in 1st half even when UTC is already the 16th', () => {
    // 2026-05-16T06:30:00Z == 2026-05-15 23:30:00 PDT
    const lateNightPacific = new Date('2026-05-16T06:30:00Z');
    expect(getPeriodIdForTimezone(lateNightPacific, 'America/Los_Angeles')).toBe('2026-5-1');
  });

  it('transitions to 2nd half at midnight Pacific on the 16th', () => {
    // 2026-05-16T07:05:00Z == 2026-05-16 00:05:00 PDT
    const earlyMorningPacific = new Date('2026-05-16T07:05:00Z');
    expect(getPeriodIdForTimezone(earlyMorningPacific, 'America/Los_Angeles')).toBe('2026-5-2');
  });
});

describe('isValidExpenseCategory', () => {
  it('validates against EXPENSE_CATEGORIES only', () => {
    expect(isValidExpenseCategory('Food')).toBe(true);
    expect(isValidExpenseCategory('Debt/Payments')).toBe(true);
    expect(isValidExpenseCategory('Groceries')).toBe(false);
    expect(isValidExpenseCategory(null)).toBe(false);
  });
});
