import React from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import { useSimpleTheme } from '../../src/simple/hooks/useSimpleTheme';
import { GridLeagueManager } from '../../src/simple/grid/GridLeagueManager';

// League Manager: reached from Profile → LEAGUE, the LEAGUE tab's empty-state
// cards (`?step=create|join`), join deep links (`?step=join&code=…`) and the LEAGUE tab's
// owner card and header (`?leagueId=…`, F-181).
export default function LeagueManagerScreen() {
  const { colors, isDark } = useSimpleTheme();
  const { step, code, leagueId } = useLocalSearchParams<{ step?: string; code?: string; leagueId?: string }>();
  const initialStep = step === 'join' || step === 'create' ? step : 'none';
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface }} edges={['top']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <GridLeagueManager initialStep={initialStep} joinCode={typeof code === 'string' && code ? code : undefined} leagueId={typeof leagueId === 'string' && leagueId ? leagueId : undefined} />
    </SafeAreaView>
  );
}
