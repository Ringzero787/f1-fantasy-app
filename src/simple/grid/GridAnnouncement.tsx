/**
 * F-223: the league's announcement on the LEAGUE tab. One at a time: the owner posts it and can take
 * it down, members are notified, read it and can put it away. Nobody replies.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, Modal, Alert, KeyboardAvoidingView, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useAuthStore } from '../../store/auth.store';
import { useAnnouncementStore } from '../../store/announcement.store';
import { MonoLabel, PillButton } from './GridBits';
import { ANNOUNCEMENT_MAX, announcementFor, announcementReady } from './announcement';
import type { League } from '../../types';

export function GridAnnouncement({ league, isOwner }: { league: League; isOwner: boolean }) {
  const { colors, family, spacing, scaled, mono } = useSimpleTheme();
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const active = useAnnouncementStore((s) => s.activeAnnouncements);
  const dismissed = useAnnouncementStore((s) => s.dismissedIds);
  const load = useAnnouncementStore((s) => s.loadActiveAnnouncements);
  const dismiss = useAnnouncementStore((s) => s.dismissAnnouncement);
  const post = useAnnouncementStore((s) => s.postAnnouncement);
  const takeDown = useAnnouncementStore((s) => s.deactivateAnnouncement);
  const posting = useAnnouncementStore((s) => s.isPosting);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => { void load([league.id]); }, [league.id, load]);

  const shown = announcementFor(active, dismissed, league.id, isOwner);

  const send = async () => {
    if (!user || posting || !announcementReady(text)) return;
    setFailed(false);
    try {
      await post(league.id, league.name, user.id, user.displayName || 'Player', text.trim());
      setText(''); setWriting(false);
    } catch { setFailed(true); } // the words stay in the box
  };
  const confirmTakeDown = () => {
    if (!shown) return;
    Alert.alert('Take this down?', 'Members will no longer see it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Take down', style: 'destructive', onPress: () => { void takeDown(league.id, shown.id); } },
    ]);
  };

  return (
    <>
      {shown ? (
        <View style={{ marginTop: 12, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.card, borderRadius: 14, padding: scaled(14), gap: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
            <MonoLabel size={10} color={colors.text.muted} numberOfLines={1} style={{ flexShrink: 1 }}>{isOwner ? 'YOUR ANNOUNCEMENT' : `FROM ${(league.ownerName || 'the owner').toUpperCase()}`}</MonoLabel>
            <Pressable onPress={isOwner ? confirmTakeDown : () => dismiss(shown.id)} hitSlop={14} accessibilityRole="button" accessibilityLabel={isOwner ? 'Take the announcement down' : 'Hide this announcement'}>
              <MonoLabel size={10} color={colors.primary}>{isOwner ? 'TAKE DOWN' : 'GOT IT'}</MonoLabel>
            </Pressable>
          </View>
          <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(14), lineHeight: scaled(20), color: colors.text.primary }}>{shown.message}</Text>
        </View>
      ) : null}
      {isOwner ? (
        <Pressable onPress={() => setWriting(true)} hitSlop={{ top: 6, bottom: 6 }} accessibilityRole="button" accessibilityHint="Every player in the league is notified" style={({ pressed }) => ({ marginTop: 10, paddingVertical: scaled(10), opacity: pressed ? 0.7 : 1 })}>
          <MonoLabel color={colors.text.primary}>{shown ? 'REPLACE ANNOUNCEMENT ›' : 'POST AN ANNOUNCEMENT ›'}</MonoLabel>
        </Pressable>
      ) : null}

      <Modal visible={writing} transparent animationType="fade" onRequestClose={() => setWriting(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <Pressable style={{ flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' }} onPress={() => setWriting(false)}>
            <Pressable onPress={() => {}} style={{ backgroundColor: colors.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderColor: colors.border, padding: spacing.xl, paddingBottom: Math.max(insets.bottom, 12) + 22, gap: 12 }}>
              <MonoLabel>{`ANNOUNCE TO ${league.name.toUpperCase()}`}</MonoLabel>
              <TextInput value={text} onChangeText={setText} placeholder="Lineups by Friday night." placeholderTextColor={colors.text.muted} multiline maxLength={ANNOUNCEMENT_MAX} accessibilityLabel="Announcement"
                style={{ backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: scaled(16), minHeight: scaled(110), textAlignVertical: 'top', fontFamily: family.ui.regular, fontSize: scaled(15), color: colors.text.primary }} />
              <Text style={[mono(10, 'medium'), { color: failed ? colors.primary : colors.text.muted }]}>{failed ? 'NOT POSTED. TRY AGAIN.' : 'EVERY PLAYER IS NOTIFIED. IT REPLACES THE LAST ONE.'}</Text>
              <PillButton label={posting ? 'POSTING…' : 'POST'} variant={announcementReady(text) ? 'primary' : 'muted'} disabled={posting || !announcementReady(text)} onPress={() => { void send(); }} />
              <Pressable onPress={() => setWriting(false)} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 8 }}><MonoLabel color={colors.text.muted}>CANCEL</MonoLabel></Pressable>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
}
