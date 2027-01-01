import React, { useEffect, useState } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppState } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Linking from 'expo-linking';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as Updates from 'expo-updates';
import { useFonts } from 'expo-font';
import {
  JetBrainsMono_500Medium,
  JetBrainsMono_700Bold,
} from '@expo-google-fonts/jetbrains-mono';
// import crashlytics from '@react-native-firebase/crashlytics';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { AppUpdateGate } from '../src/components/AppUpdateGate';
import { ComingSoonGate } from '../src/components/ComingSoonGate';
import { LaunchReveal } from '../src/simple/grid/LaunchReveal';
import { useLayout } from '../src/hooks/useLayout';
import { useAdminStore } from '../src/store/admin.store';
import { useLineupDraftStore } from '../src/store/lineupDraft.store';
import { useRemoteConfigStore } from '../src/store/remoteConfig.store';
import { useAuthStore } from '../src/store/auth.store';
import { useLastOpenAt } from '../src/hooks/useLastOpenAt';
import { usePrefsStore } from '../src/store/prefs.store';
import { usePurchaseStore } from '../src/store/purchase.store';
import { holdInvite } from '../src/utils/inviteLink';
import '../src/i18n/bootstrap';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      retry: 2,
    },
  },
});

// How long the first screen waits for its typefaces; the splash covers it
const FONT_WAIT_MS = 1500;

export default function RootLayout() {
  const { isTablet } = useLayout();

  // Grid type system (Archivo wide UI + JetBrains Mono data). The splash waits for it, briefly: text
  // drawn before its face is registered kept the system font on iOS until the app was reopened (F-227).
  // Archivo at width 125, instanced from the OFL variable font (scripts/design/make-archivo-expanded.sh):
  // the same face the Pit Wall portal uses, so the app and the portal read as one product (F-099).
  const [fontsLoaded, fontError] = useFonts({
    ArchivoExpanded_400Regular: require('../assets/fonts/ArchivoExpanded_400Regular.ttf'),
    ArchivoExpanded_700Bold: require('../assets/fonts/ArchivoExpanded_700Bold.ttf'),
    ArchivoExpanded_900Black: require('../assets/fonts/ArchivoExpanded_900Black.ttf'),
    JetBrainsMono_500Medium,
    JetBrainsMono_700Bold,
    // the Continue with Google label only (Google's sign-in button guidelines); a Latin subset
    GoogleSans_500Medium: require('../assets/fonts/GoogleSans_500Medium.ttf'),
  });
  useEffect(() => {
    if (fontError) console.warn('[fonts] load failed:', fontError.message ?? fontError);
    else if (fontsLoaded) console.log('[fonts] loaded');
  }, [fontsLoaded, fontError]);
  const [waitOver, setWaitOver] = useState(false);
  useEffect(() => { const t = setTimeout(() => setWaitOver(true), FONT_WAIT_MS); return () => clearTimeout(t); }, []);

  // Load remote config from Firestore on startup
  useEffect(() => { useRemoteConfigStore.getState().initialize(); }, []);
  // F-130: the startup fetch can run before the session is restored, and `config/app` (Moonshot,
  // the version gate) is readable only signed in. Once sign-in is known, fetch again if needed.
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  useEffect(() => { if (isAuthenticated) void useRemoteConfigStore.getState().ensureSignedInConfig(); }, [isAuthenticated]);
  // F-179: the app can stay open for days and the startup fetch can fail; back in the foreground,
  // fetch again when the data is stale or incomplete (the calendar decides contract lengths and locks)
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void useRemoteConfigStore.getState().refresh();
      // F-217: prices can have moved since the app was last in front, and a lineup may be waiting to go
      const { isAuthenticated: signedIn, isDemoMode } = useAuthStore.getState();
      if (signedIn && !isDemoMode) { void useAdminStore.getState().loadMarketCache(); useLineupDraftStore.getState().flush(); }
    });
    return () => sub.remove();
  }, []);
  // F-175: when this account last opened the app, for the Monday Rank Up email
  useLastOpenAt();

  /**
   * Open the store connection and register the purchase listener.
   *
   * This had no caller at all, in any released version, so initConnection() and
   * purchaseUpdatedListener() never ran: a purchase could not complete, because the completion
   * handler that sends the receipt to the server is that listener. StoreKit redelivers an
   * unfinished transaction on the next launch, which is exactly why this belongs at the root and
   * runs before sign-in rather than behind it — a transaction redelivered with nobody listening is
   * never finished and never granted, and the buyer has paid.
   */
  useEffect(() => {
    usePurchaseStore.getState().initializeIAP().catch((err) => console.warn('[iap] init failed:', err?.message ?? err));
    return () => usePurchaseStore.getState().cleanupIAP();
  }, []);

  // Track session count for review prompt
  useEffect(() => { usePrefsStore.getState().incrementSession(); }, []);

  // Lock phones to portrait; let tablets rotate freely
  useEffect(() => {
    if (!isTablet) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
    } else {
      ScreenOrientation.unlockAsync();
    }
  }, [isTablet]);

  useEffect(() => {
    // F-227: the router drops the link that started the app when the system is slow to hand it over
    Linking.getInitialURL().then((url) => { if (url) holdInvite(url, true); }).catch(() => {});

    // Check for OTA updates and reload immediately if available
    if (!__DEV__) {
      console.log('[OTA] Checking for updates...');
      Updates.checkForUpdateAsync()
        .then(({ isAvailable }) => {
          console.log('[OTA] Update available:', isAvailable);
          if (isAvailable) {
            return Updates.fetchUpdateAsync().then(() => {
              console.log('[OTA] Update fetched, reloading...');
              Updates.reloadAsync();
            });
          }
        })
        .catch((err) => {
          console.warn('[OTA] Update check failed:', err?.message || err);
        });
    } else {
      console.log('[OTA] Skipped — dev mode');
    }
  }, []);

  if (!fontsLoaded && !fontError && !waitOver) return null;

  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar style="auto" />
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            <Stack.Screen name="(simple)" options={{ headerShown: false }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          </Stack>
          {/* Remote-config version gate (config/app). Fails open: renders
              nothing unless a min/latest version is set and this build is below it. */}
          {/* F-207: the season-not-open screen (config/app.comingSoon). A covering view, so the
              update gate's Modal still shows over it. Fails open. */}
          <ComingSoonGate />
          <AppUpdateGate />
          {/* Cold-start reveal: the splash's U unrolls into UNDERCUT (F-067). */}
          <LaunchReveal />
        </QueryClientProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}
