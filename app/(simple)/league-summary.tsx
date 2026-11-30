import React from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import { useSimpleTheme } from '../../src/simple/hooks/useSimpleTheme';
import { GridLeagueSummary } from '../../src/simple/grid/GridLeagueSummary';

// League SUMMARY: reached from the LEAGUE tab's SUMMARY row (`?leagueId=…&raceId=…`, the race on screen).
export default function LeagueSummaryScreen() {
  const { colors, isDark } = useSimpleTheme();
  const { leagueId, raceId } = useLocalSearchParams<{ leagueId?: string; raceId?: string }>();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface }} edges={['top']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <GridLeagueSummary leagueId={typeof leagueId === 'string' && leagueId ? leagueId : undefined} raceId={typeof raceId === 'string' && raceId ? raceId : undefined} />
    </SafeAreaView>
  );
}
