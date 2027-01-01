/**
 * Names the person can change from the portal (F-100): the team's name, through the server so the
 * app's rules (2–30 characters, unique) are the ones that decide, and their own profile name, which
 * the server checks and carries to every league (F-221).
 */
import { callable } from './firebase';
import { saveErrorText } from './teamApi';

export const NAME_MIN = 2;
export const NAME_MAX = 30;

/** Trimmed, single-spaced, or null when outside the bounds. */
export function normalizeName(raw: string): string | null {
  const name = raw.replace(/\s+/g, ' ').trim();
  return name.length < NAME_MIN || name.length > NAME_MAX ? null : name;
}

export async function renameTeam(teamId: string, name: string): Promise<string> {
  const fn = await callable<{ teamId: string; name: string }, { name: string }>('renameTeam');
  const res = await fn({ teamId, name });
  return res.data.name;
}

export async function renameUser(name: string): Promise<string> {
  const fn = await callable<{ name: string }, { name: string }>('setProfileName');
  return (await fn({ name })).data.name;
}

/** A readable error for what the server refuses. */
export function renameErrorText(e: unknown): string {
  const code = (e as { code?: string })?.code ?? '';
  if (code.endsWith('already-exists')) return 'That name is taken.';
  if (/cannot be used/.test((e as Error)?.message ?? '')) return 'That name cannot be used. Try another.';
  if (code.endsWith('invalid-argument')) return `Use ${NAME_MIN} to ${NAME_MAX} characters.`;
  if (code.endsWith('resource-exhausted')) return 'Too many name changes. Try again in an hour.';
  if (code.endsWith('permission-denied')) return 'That is not your team.';
  return saveErrorText(e);
}
