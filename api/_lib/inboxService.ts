import {
  EXPENSE_CATEGORIES,
  isValidPeriodId,
  newExpenseId,
  type Expense,
  type ExpenseCategory,
  type PeriodData,
} from '../../src/types.js';
import {
  MAX_EXPENSES_PER_PERIOD,
  buildNewExpense,
  computePeriodSummary,
  isValidExpenseCategory,
  validateExpenseInput,
  type PeriodSummaryMetrics,
} from '../../src/domain/periods.js';

export interface InboxReceipt {
  source: string;
  messageId: string;
  periodId: string;
  expenseId: number;
  expense: Expense;
  createdAt: string;
  undoneAt?: string;
}

export interface InboxTransaction {
  getPeriod(periodId: string): Promise<PeriodData | null>;
  setPeriod(periodId: string, data: PeriodData): Promise<void>;
  getReceipt(receiptKey: string): Promise<InboxReceipt | null>;
  setReceipt(receiptKey: string, receipt: InboxReceipt): Promise<void>;
}

export interface InboxRepository {
  getPeriod(periodId: string): Promise<PeriodData | null>;
  runTransaction<T>(fn: (tx: InboxTransaction) => Promise<T>): Promise<T>;
}

export type InboxErrorCode =
  | 'INVALID_INPUT'
  | 'PERIOD_NOT_FOUND'
  | 'PERIOD_FULL'
  | 'RECEIPT_NOT_FOUND'
  | 'EXPENSE_NOT_FOUND'
  | 'ALREADY_UNDONE';

export class InboxError extends Error {
  readonly status: number;
  readonly code: InboxErrorCode;

  constructor(status: number, code: InboxErrorCode, message: string) {
    super(message);
    this.name = 'InboxError';
    this.status = status;
    this.code = code;
  }
}

export const makeReceiptKey = (source: string, messageId: string): string => {
  const cleanSource = source.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const cleanId = messageId.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleanSource || !cleanId) {
    throw new InboxError(400, 'INVALID_INPUT', 'Both source and messageId are required');
  }
  return `${cleanSource}__${cleanId}`.slice(0, 128);
};

export interface AddExpenseRequest {
  source: string;
  messageId: string;
  periodId: string;
  desc: string;
  amount: number;
  category: string;
}

export interface AddExpenseResult {
  status: 'created' | 'duplicate';
  receipt: InboxReceipt;
  summary: PeriodSummaryMetrics;
}

export interface UndoExpenseResult {
  status: 'undone' | 'already_undone';
  receipt: InboxReceipt;
  summary?: PeriodSummaryMetrics;
}

export interface UpdateCategoryResult {
  status: 'updated';
  receipt: InboxReceipt;
  summary: PeriodSummaryMetrics;
}

export interface SummaryResult {
  summary: PeriodSummaryMetrics;
  categories: ExpenseCategory[];
}

export class InboxService {
  private readonly repo: InboxRepository;
  private readonly now: () => Date;

  constructor(repo: InboxRepository, now: () => Date = () => new Date()) {
    this.repo = repo;
    this.now = now;
  }

  async addExpense(req: AddExpenseRequest): Promise<AddExpenseResult> {
    const receiptKey = makeReceiptKey(req.source, req.messageId);
    if (!isValidPeriodId(req.periodId)) {
      throw new InboxError(400, 'INVALID_INPUT', `Invalid periodId: ${req.periodId}`);
    }
    const validated = validateExpenseInput({
      desc: req.desc,
      amount: req.amount,
      category: req.category,
    });
    if (!validated.ok) {
      throw new InboxError(400, 'INVALID_INPUT', validated.error);
    }

    return this.repo.runTransaction(async (tx) => {
      const existingReceipt = await tx.getReceipt(receiptKey);
      if (existingReceipt) {
        const period = await tx.getPeriod(existingReceipt.periodId);
        if (!period) {
          throw new InboxError(
            404,
            'PERIOD_NOT_FOUND',
            `Period ${existingReceipt.periodId} no longer exists`
          );
        }
        return {
          status: 'duplicate',
          receipt: existingReceipt,
          summary: computePeriodSummary(existingReceipt.periodId, period),
        };
      }

      const period = await tx.getPeriod(req.periodId);
      if (!period) {
        throw new InboxError(
          404,
          'PERIOD_NOT_FOUND',
          `Period ${req.periodId} does not exist. Create it in the tracker first.`
        );
      }

      const currentExpenses = period.expenses ?? [];
      if (currentExpenses.length >= MAX_EXPENSES_PER_PERIOD) {
        throw new InboxError(
          409,
          'PERIOD_FULL',
          `Period ${req.periodId} already has the maximum ${MAX_EXPENSES_PER_PERIOD} expenses.`
        );
      }

      // Guarantee a unique numeric ID within this period even on rapid consecutive writes.
      let candidateId = newExpenseId();
      const existingIds = new Set(currentExpenses.map((e) => e.id));
      while (existingIds.has(candidateId)) {
        candidateId += 1;
      }

      const newExpense = buildNewExpense(validated.value, candidateId);
      const updatedPeriod: PeriodData = {
        bankBalance: period.bankBalance,
        expenses: [...currentExpenses, newExpense],
      };

      const receipt: InboxReceipt = {
        source: req.source.trim(),
        messageId: req.messageId.trim(),
        periodId: req.periodId,
        expenseId: newExpense.id,
        expense: newExpense,
        createdAt: this.now().toISOString(),
      };

      await tx.setPeriod(req.periodId, updatedPeriod);
      await tx.setReceipt(receiptKey, receipt);

      return {
        status: 'created',
        receipt,
        summary: computePeriodSummary(req.periodId, updatedPeriod),
      };
    });
  }

  async undoExpense(req: { source: string; messageId: string }): Promise<UndoExpenseResult> {
    const receiptKey = makeReceiptKey(req.source, req.messageId);

    return this.repo.runTransaction(async (tx) => {
      const receipt = await tx.getReceipt(receiptKey);
      if (!receipt) {
        throw new InboxError(
          404,
          'RECEIPT_NOT_FOUND',
          'No expense found for that message to undo.'
        );
      }
      if (receipt.undoneAt) {
        return { status: 'already_undone', receipt };
      }

      const period = await tx.getPeriod(receipt.periodId);
      if (!period) {
        throw new InboxError(
          404,
          'PERIOD_NOT_FOUND',
          `Period ${receipt.periodId} does not exist.`
        );
      }

      const remaining = (period.expenses ?? []).filter(
        (item) => item.id !== receipt.expenseId
      );
      const updatedPeriod: PeriodData = {
        bankBalance: period.bankBalance,
        expenses: remaining,
      };
      const updatedReceipt: InboxReceipt = {
        ...receipt,
        undoneAt: this.now().toISOString(),
      };

      await tx.setPeriod(receipt.periodId, updatedPeriod);
      await tx.setReceipt(receiptKey, updatedReceipt);

      return {
        status: 'undone',
        receipt: updatedReceipt,
        summary: computePeriodSummary(receipt.periodId, updatedPeriod),
      };
    });
  }

  async updateExpenseCategory(req: {
    source: string;
    messageId: string;
    category: string;
  }): Promise<UpdateCategoryResult> {
    const receiptKey = makeReceiptKey(req.source, req.messageId);
    if (!isValidExpenseCategory(req.category)) {
      throw new InboxError(
        400,
        'INVALID_INPUT',
        `Invalid category: ${req.category}. Must be one of: ${EXPENSE_CATEGORIES.join(', ')}`
      );
    }
    const category = req.category;

    return this.repo.runTransaction(async (tx) => {
      const receipt = await tx.getReceipt(receiptKey);
      if (!receipt) {
        throw new InboxError(404, 'RECEIPT_NOT_FOUND', 'No expense found for that message.');
      }
      if (receipt.undoneAt) {
        throw new InboxError(409, 'ALREADY_UNDONE', 'That expense was already undone.');
      }

      const period = await tx.getPeriod(receipt.periodId);
      if (!period) {
        throw new InboxError(404, 'PERIOD_NOT_FOUND', `Period ${receipt.periodId} does not exist.`);
      }

      const exists = (period.expenses ?? []).some((e) => e.id === receipt.expenseId);
      if (!exists) {
        throw new InboxError(
          404,
          'EXPENSE_NOT_FOUND',
          'That expense is no longer in the period.'
        );
      }

      const updatedExpenses = period.expenses.map((item) =>
        item.id === receipt.expenseId ? { ...item, category } : item
      );
      const updatedPeriod: PeriodData = {
        bankBalance: period.bankBalance,
        expenses: updatedExpenses,
      };
      const updatedExpense = updatedExpenses.find((e) => e.id === receipt.expenseId)!;
      const updatedReceipt: InboxReceipt = {
        ...receipt,
        expense: updatedExpense,
      };

      await tx.setPeriod(receipt.periodId, updatedPeriod);
      await tx.setReceipt(receiptKey, updatedReceipt);

      return {
        status: 'updated',
        receipt: updatedReceipt,
        summary: computePeriodSummary(receipt.periodId, updatedPeriod),
      };
    });
  }

  async getPeriodSummary(periodId: string): Promise<SummaryResult> {
    if (!isValidPeriodId(periodId)) {
      throw new InboxError(400, 'INVALID_INPUT', `Invalid periodId: ${periodId}`);
    }
    const period = await this.repo.getPeriod(periodId);
    if (!period) {
      throw new InboxError(
        404,
        'PERIOD_NOT_FOUND',
        `Period ${periodId} does not exist yet.`
      );
    }
    return {
      summary: computePeriodSummary(periodId, period),
      categories: [...EXPENSE_CATEGORIES],
    };
  }
}

/**
 * In-memory transactional repository for deterministic unit tests (zero network/Firebase).
 */
export class InMemoryInboxRepository implements InboxRepository {
  readonly periods = new Map<string, PeriodData>();
  readonly receipts = new Map<string, InboxReceipt>();

  constructor(initialPeriods?: Record<string, PeriodData>) {
    if (initialPeriods) {
      for (const [id, data] of Object.entries(initialPeriods)) {
        this.periods.set(id, structuredClone(data));
      }
    }
  }

  async getPeriod(periodId: string): Promise<PeriodData | null> {
    const found = this.periods.get(periodId);
    return found ? structuredClone(found) : null;
  }

  async runTransaction<T>(fn: (tx: InboxTransaction) => Promise<T>): Promise<T> {
    const pendingPeriods = new Map<string, PeriodData>();
    const pendingReceipts = new Map<string, InboxReceipt>();

    const tx: InboxTransaction = {
      getPeriod: async (periodId) => {
        if (pendingPeriods.has(periodId)) return structuredClone(pendingPeriods.get(periodId)!);
        const found = this.periods.get(periodId);
        return found ? structuredClone(found) : null;
      },
      setPeriod: async (periodId, data) => {
        pendingPeriods.set(periodId, structuredClone(data));
      },
      getReceipt: async (receiptKey) => {
        if (pendingReceipts.has(receiptKey)) return structuredClone(pendingReceipts.get(receiptKey)!);
        const found = this.receipts.get(receiptKey);
        return found ? structuredClone(found) : null;
      },
      setReceipt: async (receiptKey, receipt) => {
        pendingReceipts.set(receiptKey, structuredClone(receipt));
      },
    };

    const result = await fn(tx);
    for (const [k, v] of pendingPeriods) this.periods.set(k, v);
    for (const [k, v] of pendingReceipts) this.receipts.set(k, v);
    return result;
  }
}
