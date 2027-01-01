import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ConstructorThemeId } from '../config/themes';

export type UiMode = 'complex' | 'simple';
export type ThemeMode = 'system' | 'light' | 'dark';

interface PrefsState {
  showLocalTime: boolean;
  toggleLocalTime: () => void;
  displayScale: number;
  setDisplayScale: (scale: number) => void;
  constructorTheme: ConstructorThemeId;
  setConstructorTheme: (id: ConstructorThemeId) => void;
  uiMode: UiMode;
  setUiMode: (mode: UiMode) => void;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  /** Explicit language choice. null means follow the device locale. */
  language: string | null;
  setLanguage: (code: string | null) => void;

  // Review prompt tracking
  hasPromptedReview: boolean;
  lastReviewPromptDate: number | null;
  sessionCount: number;
  incrementSession: () => void;
  markReviewPrompted: () => void;

  // Weekend recap — last race the user has seen the post-weekend summary for
  lastSeenRecapRaceId: string | null;
  /** F-130: per team (a two-team player gets one recap per team), teamId → last race seen */
  seenRecaps: Record<string, string>;
  markRecapSeen: (raceId: string, teamId?: string | null) => void;
  /** F-221: the account that was asked for a profile name on this phone; it is asked once */
  profileNameAskedFor: string | null;
  markProfileNameAsked: (userId: string) => void;
}

export const usePrefsStore = create<PrefsState>()(
  persist(
    (set) => ({
      showLocalTime: false,
      toggleLocalTime: () => set((s) => ({ showLocalTime: !s.showLocalTime })),
      displayScale: 1.0,
      setDisplayScale: (scale: number) => set({ displayScale: scale }),
      constructorTheme: 'default' as ConstructorThemeId,
      setConstructorTheme: (id: ConstructorThemeId) => set({ constructorTheme: id }),
      uiMode: 'simple' as UiMode,
      setUiMode: (mode: UiMode) => set({ uiMode: mode }),
      themeMode: 'system' as ThemeMode,
      setThemeMode: (mode: ThemeMode) => set({ themeMode: mode }),
      language: null,
      setLanguage: (code: string | null) => set({ language: code }),

      // Review prompt
      hasPromptedReview: false,
      lastReviewPromptDate: null,
      sessionCount: 0,
      incrementSession: () => set((s) => ({ sessionCount: s.sessionCount + 1 })),
      markReviewPrompted: () => set({ hasPromptedReview: true, lastReviewPromptDate: Date.now() }),

      lastSeenRecapRaceId: null,
      seenRecaps: {},
      markRecapSeen: (raceId: string, teamId?: string | null) => set((s) => ({ lastSeenRecapRaceId: raceId, seenRecaps: teamId ? { ...s.seenRecaps, [teamId]: raceId } : s.seenRecaps })),
      profileNameAskedFor: null,
      markProfileNameAsked: (userId: string) => set({ profileNameAskedFor: userId }),
    }),
    {
      name: 'prefs-storage',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);
