import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { PeriodData } from '../../src/types.js';
import type { InboxReceipt, InboxRepository, InboxTransaction } from './inboxService.js';

let cachedDb: Firestore | null = null;

export const getAdminFirestore = (): Firestore => {
  if (cachedDb) return cachedDb;

  if (getApps().length === 0) {
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n');

    if (process.env.FIRESTORE_EMULATOR_HOST) {
      initializeApp({ projectId: projectId || 'demo-expense-tracker' });
    } else if (projectId && clientEmail && privateKey) {
      initializeApp({
        credential: cert({ projectId, clientEmail, privateKey }),
        projectId,
      });
    } else {
      throw new Error(
        'Missing Firebase Admin credentials: set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIRESTORE_EMULATOR_HOST for local emulator).'
      );
    }
  }

  cachedDb = getFirestore();
  return cachedDb;
};

const parsePeriodDoc = (data: Record<string, unknown> | undefined): PeriodData | null => {
  if (!data || data._deleted) return null;
  return {
    bankBalance: typeof data.bankBalance === 'number' ? data.bankBalance : 0,
    expenses: Array.isArray(data.expenses) ? (data.expenses as PeriodData['expenses']) : [],
  };
};

export class FirestoreInboxRepository implements InboxRepository {
  private readonly db: Firestore;
  private readonly uid: string;

  constructor(db: Firestore, uid: string) {
    if (!uid.trim()) {
      throw new Error('TRACKER_USER_UID env var is required');
    }
    this.db = db;
    this.uid = uid.trim();
  }

  private periodRef(periodId: string) {
    return this.db.collection('users').doc(this.uid).collection('periods').doc(periodId);
  }

  private receiptRef(receiptKey: string) {
    return this.db.collection('users').doc(this.uid).collection('inboxReceipts').doc(receiptKey);
  }

  async getPeriod(periodId: string): Promise<PeriodData | null> {
    const snap = await this.periodRef(periodId).get();
    if (!snap.exists) return null;
    return parsePeriodDoc(snap.data());
  }

  async runTransaction<T>(fn: (tx: InboxTransaction) => Promise<T>): Promise<T> {
    return this.db.runTransaction(async (fsTx) => {
      const tx: InboxTransaction = {
        getPeriod: async (periodId) => {
          const snap = await fsTx.get(this.periodRef(periodId));
          if (!snap.exists) return null;
          return parsePeriodDoc(snap.data());
        },
        setPeriod: async (periodId, data) => {
          fsTx.set(this.periodRef(periodId), data, { merge: true });
        },
        getReceipt: async (receiptKey) => {
          const snap = await fsTx.get(this.receiptRef(receiptKey));
          if (!snap.exists) return null;
          return snap.data() as InboxReceipt;
        },
        setReceipt: async (receiptKey, receipt) => {
          fsTx.set(this.receiptRef(receiptKey), receipt);
        },
      };
      return fn(tx);
    });
  }
}
