import React from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useLineupDraftStore } from '../../store/lineupDraft.store';
import { MonoLabel } from './GridBits';
import { draftNotice, type DraftNotice, type LineupDraft } from './lineupDraft';

const LABEL: Record<DraftNotice['actions'][number], string> = { send: 'SAVE AT NEW PRICES', retry: 'TRY NOW', edit: 'EDIT', discard: 'DISCARD' };

/** F-217: a saved lineup the server has not confirmed: where it stands, and what the player can do. */
export function GridDraftBanner({ draft, nowMs, onEdit, style }: { draft: LineupDraft; nowMs: number; onEdit: () => void; style?: StyleProp<ViewStyle> }) {
  const { colors, family, scaled } = useSimpleTheme();
  const n = draftNotice(draft, nowMs);
  const store = useLineupDraftStore.getState();
  const discard = async () => { if (await store.discard(draft.teamId)) Alert.alert('Already saved', 'This lineup had reached the server before you discarded it. Edit your team to change it.'); };
  const act = { send: () => store.sendAtNewPrices(draft.teamId), retry: () => store.retry(draft.teamId), edit: onEdit, discard: () => { void discard(); } };
  if (n.busy) {
    return (
      <View testID="grid-draft" accessible accessibilityLiveRegion="polite" accessibilityLabel={n.title} style={[{ flexDirection: 'row', alignItems: 'center', gap: 8 }, style]}>
        <ActivityIndicator size="small" color={colors.text.muted} />
        <MonoLabel size={10} color={colors.text.muted}>{n.title.toUpperCase()}</MonoLabel>
      </View>
    );
  }
  return (
    <View testID="grid-draft" style={[{ borderWidth: 1, borderColor: colors.warning, backgroundColor: colors.card, borderRadius: 14, paddingVertical: scaled(12), paddingHorizontal: scaled(14), gap: 6 }, style]}>
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={`${n.title}. ${n.body}`} style={{ gap: 6 }}>
        <Text style={{ fontFamily: family.ui.black, fontSize: scaled(15), lineHeight: scaled(20), color: colors.text.primary }}>{n.title}</Text>
        <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(13), lineHeight: scaled(19), color: colors.text.secondary }}>{n.body}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 }}>
        {n.actions.map((a) => (
          <Pressable key={a} onPress={act[a]} accessibilityRole="button" style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
            <MonoLabel color={a === 'discard' ? colors.text.muted : colors.primary}>{LABEL[a]}</MonoLabel>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
