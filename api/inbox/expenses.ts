import type { VercelRequest, VercelResponse } from '@vercel/node';
import { verifyBearerToken } from '../_lib/auth.js';
import { FirestoreInboxRepository, getAdminFirestore } from '../_lib/firebaseAdmin.js';
import { InboxError, InboxService } from '../_lib/inboxService.js';

const getService = (): InboxService => {
  const uid = process.env.TRACKER_USER_UID;
  if (!uid) {
    throw new Error('TRACKER_USER_UID is not configured');
  }
  return new InboxService(new FirestoreInboxRepository(getAdminFirestore(), uid));
};

export const createExpensesHandler = (
  serviceFactory: () => InboxService,
  secretProvider: () => string | undefined = () => process.env.INBOX_API_SECRET
) => {
  return async (req: VercelRequest, res: VercelResponse): Promise<void> => {
    if (!verifyBearerToken(req.headers.authorization, secretProvider())) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;

    try {
      const service = serviceFactory();

      if (req.method === 'POST') {
        const result = await service.addExpense({
          source: String(body.source ?? ''),
          messageId: String(body.messageId ?? ''),
          periodId: String(body.periodId ?? ''),
          desc: String(body.desc ?? ''),
          amount: Number(body.amount),
          category: String(body.category ?? ''),
        });
        res.status(result.status === 'created' ? 201 : 200).json(result);
        return;
      }

      if (req.method === 'DELETE') {
        const result = await service.undoExpense({
          source: String(body.source ?? ''),
          messageId: String(body.messageId ?? ''),
        });
        res.status(200).json(result);
        return;
      }

      if (req.method === 'PATCH') {
        const result = await service.updateExpenseCategory({
          source: String(body.source ?? ''),
          messageId: String(body.messageId ?? ''),
          category: String(body.category ?? ''),
        });
        res.status(200).json(result);
        return;
      }

      res.setHeader('Allow', 'POST, PATCH, DELETE');
      res.status(405).json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' });
    } catch (error) {
      if (error instanceof InboxError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Inbox expenses API error:', error instanceof Error ? error.message : 'unknown');
      res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
    }
  };
};

export default createExpensesHandler(getService);
