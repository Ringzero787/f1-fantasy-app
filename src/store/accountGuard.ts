import { useAuthStore } from './auth.store';

/** F-216: true once the account that began a read has gone; its answer must then be dropped. */
export function accountGuard(): () => boolean {
  const uid = useAuthStore.getState().user?.id;
  return () => useAuthStore.getState().user?.id !== uid;
}
