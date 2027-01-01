import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useAuthStore } from '../../store/auth.store';
import { usePrefsStore } from '../../store/prefs.store';
import { useTeamStore } from '../../store/team.store';
import { needsProfileName, profileNameError } from '../../utils/profileName';
import { AuthError, GridField } from './GridAuthBits';
import { MonoLabel, PillButton } from './GridBits';

/** True while the question below covers the screen, so nothing else opens over it. */
export function useProfileNameAsked(): boolean {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const needed = useAuthStore((s) => needsProfileName(s.user, s.isDemoMode));
  const hasTeam = useTeamStore((s) => s.userTeams.length > 0);
  const askedFor = usePrefsStore((s) => s.profileNameAskedFor);
  return needed && !!userId && hasTeam && askedFor !== userId;
}

/**
 * F-221: asks a player who already has a team for a profile name, once per phone. A new player is
 * asked beside the team name instead (GridCreateTeam). Until one is chosen others see the team name.
 * A covering view, not a Modal, so the season gate and the update gate still show over it.
 */
export function GridProfileNamePrompt() {
  const { colors, family, spacing, scaled, title } = useSimpleTheme();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const asked = useProfileNameAsked();
  const setProfileName = useAuthStore((s) => s.setProfileName);
  const markAsked = usePrefsStore((s) => s.markProfileNameAsked);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!asked || !userId) return null;
  const valid = name.trim().length >= 2;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true); setError(null);
    try { await setProfileName(name.trim()); } catch (e) { setError(profileNameError(e)); } finally { setBusy(false); }
  };

  return (
    <SafeAreaView style={[StyleSheet.absoluteFill, { backgroundColor: colors.surface, zIndex: 100, elevation: 100 }]} accessibilityViewIsModal>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center', paddingHorizontal: spacing.xl, gap: 14 }}>
        <Text accessibilityRole="header" style={title}>Pick a profile name</Text>
        <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(14), lineHeight: scaled(21), color: colors.text.secondary }}>
          Other players see this next to your team, never your real name. Until you pick one, they see only your team name.
        </Text>
        <GridField label="PROFILE NAME" value={name} onChangeText={(t) => { setName(t); setError(null); }} placeholder="Late Braker" maxLength={30} autoCapitalize="words" autoComplete="off" returnKeyType="done" onSubmitEditing={save} />
        <AuthError messages={error ? [error] : []} />
        <PillButton label={busy ? 'SAVING…' : 'SAVE NAME'} variant={valid ? 'primary' : 'muted'} disabled={!valid || busy} onPress={save} />
        <Pressable onPress={() => markAsked(userId)} disabled={busy} style={{ alignItems: 'center', paddingVertical: 12 }} accessibilityRole="button" accessibilityLabel="Later. You can choose one in your profile">
          <MonoLabel color={colors.text.muted}>LATER · IT IS IN YOUR PROFILE</MonoLabel>
        </Pressable>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
