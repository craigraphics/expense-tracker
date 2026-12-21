import { describe, it, expect } from 'vitest';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { InMemoryInboxRepository, InboxService } from '../_lib/inboxService';
import { createExpensesHandler } from './expenses';
import { createSummaryHandler } from './summary';

const createMockResponse = () => {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = undefined;

  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return res;
    },
  } as unknown as VercelResponse;

  return {
    res,
    getStatus: () => statusCode,
    getJson: () => jsonBody as Record<string, unknown>,
    getHeaders: () => headers,
  };
};

describe('inbox HTTP handlers', () => {
  const SECRET = 'test-bearer-secret';

  const setup = () => {
    const repo = new InMemoryInboxRepository({
      '2026-12-2': {
        bankBalance: 1500,
        expenses: [{ id: 1, desc: 'Rent', amount: 1000, category: 'Housing', paid: true }],
      },
    });
    const service = new InboxService(repo, () => new Date('2026-12-20T18:00:00Z'));
    return {
      expensesHandler: createExpensesHandler(() => service, () => SECRET),
      summaryHandler: createSummaryHandler(() => service, () => SECRET),
    };
  };

  it('rejects unauthenticated requests with 401', async () => {
    const { expensesHandler, summaryHandler } = setup();

    const r1 = createMockResponse();
    await expensesHandler(
      { method: 'POST', headers: {}, body: {} } as unknown as VercelRequest,
      r1.res
    );
    expect(r1.getStatus()).toBe(401);

    const r2 = createMockResponse();
    await summaryHandler(
      { method: 'GET', headers: { authorization: 'Bearer wrong' }, query: {} } as unknown as VercelRequest,
      r2.res
    );
    expect(r2.getStatus()).toBe(401);
  });

  it('handles POST -> duplicate POST -> PATCH -> DELETE -> GET summary lifecycle', async () => {
    const { expensesHandler, summaryHandler } = setup();
    const auth = { authorization: `Bearer ${SECRET}` };

    // Create
    const createRes = createMockResponse();
    await expensesHandler(
      {
        method: 'POST',
        headers: auth,
        body: {
          source: 'telegram',
          messageId: 'tg-100',
          periodId: '2026-12-2',
          desc: 'Groceries',
          amount: 42,
          category: 'Food',
        },
      } as unknown as VercelRequest,
      createRes.res
    );
    expect(createRes.getStatus()).toBe(201);
    expect(createRes.getJson().status).toBe('created');

    // Duplicate delivery
    const dupRes = createMockResponse();
    await expensesHandler(
      {
        method: 'POST',
        headers: auth,
        body: {
          source: 'telegram',
          messageId: 'tg-100',
          periodId: '2026-12-2',
          desc: 'Groceries',
          amount: 42,
          category: 'Food',
        },
      } as unknown as VercelRequest,
      dupRes.res
    );
    expect(dupRes.getStatus()).toBe(200);
    expect(dupRes.getJson().status).toBe('duplicate');

    // Change category
    const patchRes = createMockResponse();
    await expensesHandler(
      {
        method: 'PATCH',
        headers: auth,
        body: {
          source: 'telegram',
          messageId: 'tg-100',
          category: 'Health',
        },
      } as unknown as VercelRequest,
      patchRes.res
    );
    expect(patchRes.getStatus()).toBe(200);
    expect(patchRes.getJson().status).toBe('updated');

    // Summary
    const sumRes = createMockResponse();
    await summaryHandler(
      {
        method: 'GET',
        headers: auth,
        query: { periodId: '2026-12-2' },
      } as unknown as VercelRequest,
      sumRes.res
    );
    expect(sumRes.getStatus()).toBe(200);
    expect((sumRes.getJson().summary as Record<string, unknown>).leftOver).toBe(458);

    // Undo
    const undoRes = createMockResponse();
    await expensesHandler(
      {
        method: 'DELETE',
        headers: auth,
        body: { source: 'telegram', messageId: 'tg-100' },
      } as unknown as VercelRequest,
      undoRes.res
    );
    expect(undoRes.getStatus()).toBe(200);
    expect(undoRes.getJson().status).toBe('undone');
    expect((undoRes.getJson().summary as Record<string, unknown>).leftOver).toBe(500);
  });
});
