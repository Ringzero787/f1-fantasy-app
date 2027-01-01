import { create } from 'zustand';

/** F-228: the second team is started from the profile page; the Team tab shows its form while this is true. In memory only. */
interface SecondTeamState {
  creating: boolean;
  setCreating: (creating: boolean) => void;
}

export const useSecondTeamStore = create<SecondTeamState>()((set) => ({
  creating: false,
  setCreating: (creating) => set({ creating }),
}));
