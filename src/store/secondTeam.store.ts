import { create } from 'zustand';

/** F-228: the second team is started from the profile page; the Team tab shows its form while `creating`. In memory only. */
interface SecondTeamState {
  creating: boolean;
  /** goes up with every tap of Create, so a tap while the form is already open still brings it to the front */
  asked: number;
  start: () => void;
  stop: () => void;
}

export const useSecondTeamStore = create<SecondTeamState>()((set) => ({
  creating: false,
  asked: 0,
  start: () => set((s) => ({ creating: true, asked: s.asked + 1 })),
  stop: () => set({ creating: false }),
}));
