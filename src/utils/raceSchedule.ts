import type { RaceSchedule } from '../types';

/** A schedule's times as Dates, from Firestore Timestamps, their saved {seconds} form, ISO strings (a saved copy) or epoch ms. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- stored in several shapes over the seasons
export function parseScheduleDates(schedule: any): RaceSchedule {
  if (!schedule) {
    return {} as RaceSchedule;
  }

  const toSafeDate = (val: any): Date | undefined => {
    if (!val) return undefined;
    if (val.toDate) return val.toDate(); // Firestore Timestamp
    if (typeof val.seconds === 'number') return new Date(val.seconds * 1000); // Serialized Timestamp
    const d = new Date(val);
    return isNaN(d.getTime()) ? undefined : d;
  };

  return {
    fp1: toSafeDate(schedule.fp1) || new Date(),
    fp2: toSafeDate(schedule.fp2),
    fp3: toSafeDate(schedule.fp3),
    sprintQualifying: toSafeDate(schedule.sprintQualifying),
    sprint: toSafeDate(schedule.sprint),
    qualifying: toSafeDate(schedule.qualifying) || new Date(),
    race: toSafeDate(schedule.race) || new Date(),
  };
}
