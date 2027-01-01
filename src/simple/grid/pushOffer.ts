import type { PushPermission } from '../../services/notification.service';

/**
 * F-223: whether to offer phone notifications. Only while the phone would still show its prompt,
 * and never again on this phone after NOT NOW. Amazon tablets have no push service for the app to use.
 */
export function offerPush(i: { permission: PushPermission | null; declined: boolean; demo: boolean; amazon: boolean; web: boolean }): boolean {
  return i.permission === 'undetermined' && !i.declined && !i.demo && !i.amazon && !i.web;
}
