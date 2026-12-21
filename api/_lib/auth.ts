import { createHash, timingSafeEqual } from 'node:crypto';

const sha256 = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest();

/**
 * Constant-time Bearer token check. Returns false if either header or secret is missing/blank.
 */
export const verifyBearerToken = (
  authHeader: string | string[] | undefined,
  expectedSecret: string | undefined
): boolean => {
  if (!expectedSecret || !expectedSecret.trim()) return false;
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!raw || !raw.startsWith('Bearer ')) return false;
  const provided = raw.slice('Bearer '.length).trim();
  if (!provided) return false;
  return timingSafeEqual(sha256(provided), sha256(expectedSecret.trim()));
};
