import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getPeriodIdForTimezone } from '../../src/domain/periods.js';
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

export const createSummaryHandler = (
  serviceFactory: () => InboxService,
  secretProvider: () => string | undefined = () => process.env.INBOX_API_SECRET
) => {
  return async (req: VercelRequest, res: VercelResponse): Promise<void> => {
    if (!verifyBearerToken(req.headers.authorization, secretProvider())) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      res.status(405).json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' });
      return;
    }

    const rawPeriod = Array.isArray(req.query.periodId)
      ? req.query.periodId[0]
      : req.query.periodId;
    const periodId = rawPeriod?.trim() || getPeriodIdForTimezone();

    try {
      const result = await serviceFactory().getPeriodSummary(periodId);
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof InboxError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Inbox summary API error:', error instanceof Error ? error.message : 'unknown');
      res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
    }
  };
};

export default createSummaryHandler(getService);
