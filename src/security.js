import { randomBytes, scrypt as derive, timingSafeEqual, createHash, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(derive);
export const secret = (bytes = 32) => randomBytes(bytes).toString('hex');
export const hash = value => createHash('sha256').update(value).digest('hex');
export const deviceIdPattern = /^slip-[0-9a-f]{12}$/;
export const credentialPattern = /^[0-9a-f]{32}$/;
export async function passwordHash(password) {
  const salt = secret(16);
  const result = await scrypt(password, salt, 64);
  return `scrypt:${salt}:${result.toString('hex')}`;
}
export async function passwordMatches(password, saved) {
  if (!saved) return false;
  const [algorithm, salt, digest] = saved.split(':');
  if (algorithm !== 'scrypt' || !salt || !digest) return false;
  const result = await scrypt(password, salt, 64);
  const expected = Buffer.from(digest, 'hex');
  return result.length === expected.length && timingSafeEqual(result, expected);
}
export function signature(key, resource, expires) {
  return createHmac('sha256', key).update(`${resource}:${expires}`).digest('hex');
}
export function verifySignature(key, resource, expires, supplied, now = Date.now()) {
  if (!Number.isSafeInteger(Number(expires)) || Number(expires) < now || Number(expires) > now + 3600000 || !/^[a-f0-9]{64}$/.test(supplied || '')) return false;
  return timingSafeEqual(Buffer.from(signature(key, resource, expires), 'hex'), Buffer.from(supplied, 'hex'));
}
export function canPublish(id, topic, retain = false) {
  return deviceIdPattern.test(id) && ['status', 'state', 'event'].some(t => topic === `slip/v1/${id}/${t}` && (t !== 'event' || !retain));
}
export function canSubscribe(id, topic) { return deviceIdPattern.test(id) && topic === `slip/v1/${id}/cmd`; }
export function cleanUser(user) {
  return user && { id: user.id, username: user.username, display_name: user.display_name, bio: user.bio, avatar: user.avatar, discoverable: user.discoverable };
}
export class AppError extends Error { constructor(status, message) { super(message); this.status = status; } }
export const requireThat = (condition, status, message) => { if (!condition) throw new AppError(status, message); };
