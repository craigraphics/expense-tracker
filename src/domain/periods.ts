import {
  EXPENSE_CATEGORIES,
  VALIDATION,
  formatPeriodWithYear,
  newExpenseId,
  type Expense,
  type ExpenseCategory,
  type PeriodData,
} from '../types.js';
import { formatCurrency } from '../utils/formatCurrency.js';
import { periodDateRange, periodTitle } from '../utils/periodFormat.js';

export const MAX_EXPENSES_PER_PERIOD = 200;
export const DEFAULT_TIMEZONE = 'America/Los_Angeles';

export interface ValidatedExpenseInput {
  desc: string;
  amount: number;
  category: ExpenseCategory;
}

export type ValidationResult =
  | { ok: true; value: ValidatedExpenseInput }
  | { ok: false; error: string };

export interface PeriodSummaryMetrics {
  periodId: string;
  label: string;
  title: string;
  dateRange: string;
  bankBalance: number;
  totalPlanned: number;
  leftOver: number;
  paidAmount: number;
  stillToPay: number;
  savings: number;
  paidCount: number;
  count: number;
}

export const roundCurrency = (value: number): number =>
  Math.round(value * 100) / 100;

export const isValidExpenseCategory = (value: unknown): value is ExpenseCategory =>
  typeof value === 'string' &&
  (EXPENSE_CATEGORIES as readonly string[]).includes(value);

/**
 * Validate raw expense fields using the tracker's canonical rules.
 * Used by both the web UI and the authenticated inbox API so they never drift.
 */
export const validateExpenseInput = (input: {
  desc: unknown;
  amount: unknown;
  category?: unknown;
}): ValidationResult => {
  if (typeof input.desc !== 'string' || !input.desc.trim()) {
    return { ok: false, error: 'Add a description' };
  }
  const trimmedDesc = input.desc.trim();
  if (trimmedDesc.length > VALIDATION.DESC_MAX_LENGTH) {
    return {
      ok: false,
      error: `Keep the description under ${VALIDATION.DESC_MAX_LENGTH} characters`,
    };
  }

  const parsedAmount =
    typeof input.amount === 'number'
      ? input.amount
      : typeof input.amount === 'string'
        ? parseFloat(input.amount)
        : Number.NaN;

  if (!Number.isFinite(parsedAmount)) {
    return { ok: false, error: 'Enter an amount' };
  }
  const roundedAmount = roundCurrency(parsedAmount);
  if (roundedAmount < VALIDATION.AMOUNT_MIN) {
    return {
      ok: false,
      error: `The amount must be at least ${formatCurrency(VALIDATION.AMOUNT_MIN)}`,
    };
  }
  if (roundedAmount > VALIDATION.AMOUNT_MAX) {
    return {
      ok: false,
      error: `The amount can't exceed ${formatCurrency(VALIDATION.AMOUNT_MAX)}`,
    };
  }

  if (input.category !== undefined && !isValidExpenseCategory(input.category)) {
    return {
      ok: false,
      error: `Invalid category: ${String(input.category)}. Must be one of: ${EXPENSE_CATEGORIES.join(', ')}`,
    };
  }

  return {
    ok: true,
    value: {
      desc: trimmedDesc,
      amount: roundedAmount,
      category: (input.category as ExpenseCategory | undefined) ?? 'Other',
    },
  };
};

/**
 * Create a new Expense matching manual UI creation: paid defaults to false,
 * amount is rounded to cents, and bankBalance is untouched.
 */
export const buildNewExpense = (
  input: ValidatedExpenseInput,
  id: number = newExpenseId()
): Expense => ({
  id,
  desc: input.desc,
  amount: roundCurrency(input.amount),
  category: input.category,
  paid: false,
});

/**
 * Canonical period totals used by both Dashboard/PeriodSummary and the inbox API.
 */
export const computePeriodSummary = (
  periodId: string,
  data: PeriodData
): PeriodSummaryMetrics => {
  const expenses = data.expenses ?? [];
  const bankBalance = roundCurrency(data.bankBalance ?? 0);
  const totalPlanned = roundCurrency(
    expenses.reduce((sum, item) => sum + item.amount, 0)
  );
  const savings = roundCurrency(
    expenses.reduce((sum, item) => sum + (item.category === 'Savings' ? item.amount : 0), 0)
  );
  const paidAmount = roundCurrency(
    expenses.reduce((sum, item) => sum + (item.paid ? item.amount : 0), 0)
  );
  const paidCount = expenses.filter((item) => item.paid).length;
  const leftOver = roundCurrency(bankBalance - totalPlanned);
  const stillToPay = roundCurrency(totalPlanned - paidAmount);

  return {
    periodId,
    label: formatPeriodWithYear(periodId),
    title: periodTitle(periodId),
    dateRange: periodDateRange(periodId),
    bankBalance,
    totalPlanned,
    leftOver,
    paidAmount,
    stillToPay,
    savings,
    paidCount,
    count: expenses.length,
  };
};

/**
 * Timezone-aware period ID (defaults to America/Los_Angeles) so serverless UTC clocks
 * never shift late-night Pacific dates across the 15th/16th or month-end boundary.
 */
export const getPeriodIdForTimezone = (
  date: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): string => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);

  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);
  const half = day <= 15 ? '1' : '2';
  return `${year}-${month}-${half}`;
};
