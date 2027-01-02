import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, Image, type StyleProp, type ViewStyle, type TextStyle } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { S_COLORS_DARK, S_COLORS_LIGHT } from '../theme/simpleTheme';
import { getInitials } from '../../utils/avatarColors';

// ── Mono section label ─────────────────────────────────────────────────────
// 11px JetBrains Mono 700, tracking 0.18em, uppercase, muted by default.
export function MonoLabel({ children, color, size, style, numberOfLines }: {
  children: React.ReactNode;
  color?: string;
  size?: number;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const { label, scaled } = useSimpleTheme();
  const fontSize = size ? scaled(size) : label.fontSize;
  return (
    <Text
      numberOfLines={numberOfLines}
      style={[label, { fontSize, letterSpacing: fontSize * 0.18 }, color ? { color } : null, style]}
    >
      {children}
    </Text>
  );
}

// ── Avatar chip ────────────────────────────────────────────────────────────
// text.primary fill with inverse initials; shows the photo when there is one.
export function initialsOf(name?: string | null): string {
  return name ? getInitials(name) : '·';
}

export function GridAvatar({ name, imageUrl, size = 36, onPress, style }: {
  name?: string | null;
  imageUrl?: string | null;
  size?: number;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, family, scaled } = useSimpleTheme();
  const [broken, setBroken] = useState(false);
  const s = scaled(size);
  const body = imageUrl && !broken ? (
    <Image
      source={{ uri: imageUrl }}
      onError={() => setBroken(true)}
      style={{ width: s, height: s, borderRadius: 999 }}
      accessibilityIgnoresInvertColors
    />
  ) : (
    <View style={{ width: s, height: s, borderRadius: 999, backgroundColor: colors.text.primary, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontFamily: family.ui.black, fontSize: Math.round(s / 3), color: colors.text.inverse }}>
        {initialsOf(name)}
      </Text>
    </View>
  );
  if (!onPress) return <View style={style}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Profile"
      hitSlop={8}
      style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }, style]}
    >
      {body}
    </Pressable>
  );
}

// ── Segmented pill (tab bar, DARK/LIGHT, PTS/$) ────────────────────────────
// `card` track, 4px padding, active segment text.primary fill + inverse label.
/** Pit Wall's mark on a control or figure that is its work (F-229). `onInverse`: on a selected (inverted) pill. */
export function PitWallDot({ onInverse = false }: { onInverse?: boolean }) {
  const { colors, isDark, scaled } = useSimpleTheme();
  // the selected pill is the other theme's ground, where this theme's gold would wash out
  const color = onInverse ? (isDark ? S_COLORS_LIGHT.gold : S_COLORS_DARK.gold) : colors.gold;
  return <View style={{ width: scaled(6), height: scaled(6), borderRadius: scaled(3), backgroundColor: color }} />;
}

export function SegmentPill<T extends string>({ segments, value, onChange, size = 12, padY = 14, style }: {
  /** `next` softly outlines the segment the player should go to next. `pitwall` marks it with Pit Wall's gold dot. */
  segments: { key: T; label: string; badge?: boolean; next?: boolean; pitwall?: boolean; spoken?: string }[];
  value: T;
  onChange: (key: T) => void;
  size?: number;
  padY?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, family, scaled } = useSimpleTheme();
  const fontSize = scaled(size);
  return (
    <View style={[{ flexDirection: 'row', backgroundColor: colors.card, borderRadius: 999, padding: 4 }, style]}>
      {segments.map((seg) => {
        const active = seg.key === value;
        const next = !!seg.next && !active;
        return (
          <Pressable
            key={seg.key}
            onPress={() => onChange(seg.key)}
            accessibilityRole="tab"
            accessibilityLabel={seg.spoken}
            accessibilityHint={next ? 'Still to pick' : undefined}
            accessibilityState={{ selected: active }}
            style={({ pressed }) => ({
              flex: 1,
              paddingVertical: scaled(padY),
              paddingHorizontal: 4,
              borderRadius: 999,
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'row',
              gap: 6,
              backgroundColor: active ? colors.text.primary : next ? colors.surface : 'transparent',
              borderWidth: 1,
              borderColor: next ? colors.text.primary : 'transparent',
              opacity: pressed && !active ? 0.6 : 1,
            })}
          >
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={{ flexShrink: 1, fontFamily: family.ui.black, fontSize, letterSpacing: fontSize * 0.08, color: active ? colors.text.inverse : next ? colors.text.primary : colors.text.muted }}>
              {seg.label}
            </Text>
            {seg.pitwall ? <PitWallDot onInverse={active} /> : null}
            {seg.badge && !active ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.primary }} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Pill button (SAVE LINEUP, SIGN OUT, JOIN LEAGUE …) ─────────────────────
/**
 * A number you have to be able to read at a glance.
 *
 * The chip shape is grouping, not contrast: `card` on `surface` is only 1.11:1 and the border
 * 1.23:1, in both themes. What fixes legibility here is the text colour, not the container.
 *
 * The picker's BUDGET was a bare `MonoLabel` in `text.muted`, which measures **exactly** 4.50:1 on
 * the dark surface — the AA floor for *normal* text, and the wrong bar for a 10px label with 0.18em
 * letterspacing. The palette comment says "≥ 4.5:1" and is technically right; on a phone it read as
 * invisible. `text.primary` on `card` is 15.6:1, and the label keeps `text.secondary` at 8.3:1.
 * `__tests__/simple/valuePillContrast.test.ts` measures all of them, in both themes.
 *
 * `tone` says what the number means, and deliberately never red: red is the accent this UI uses for
 * an error (a negative BANK AFTER), and a budget you still have is not an error.
 */
export function ValuePill({ label, value, tone = 'normal', style }: {
  label: string;
  value: string;
  tone?: 'normal' | 'caution';
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, label: labelStyle, scaled } = useSimpleTheme();
  const fg = tone === 'caution' ? colors.warning : colors.text.primary;
  const fontSize = labelStyle.fontSize;
  return (
    <View
      style={[{
        flexDirection: 'row', alignItems: 'center', gap: scaled(6),
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: tone === 'caution' ? colors.warning : colors.border,
        borderRadius: 999,
        paddingHorizontal: scaled(10),
        paddingVertical: scaled(4),
      }, style]}
    >
      <Text style={[labelStyle, { fontSize, letterSpacing: fontSize * 0.18, color: colors.text.secondary }]}>{label}</Text>
      <Text style={[labelStyle, { fontSize, letterSpacing: fontSize * 0.18, color: fg }]}>{value}</Text>
    </View>
  );
}

export function PillButton({ label, onPress, variant = 'primary', disabled, style }: {
  label: string;
  onPress?: () => void;
  variant?: 'primary' | 'muted' | 'outline' | 'inverse';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, family, scaled } = useSimpleTheme();
  const look = useMemo(() => {
    switch (variant) {
      case 'primary': return { bg: colors.primary, fg: '#F2F2F2', border: colors.primary };
      case 'inverse': return { bg: colors.text.primary, fg: colors.text.inverse, border: colors.text.primary };
      case 'outline': return { bg: 'transparent', fg: colors.text.muted, border: colors.borderStrong };
      default: return { bg: colors.card, fg: colors.text.muted, border: colors.card };
    }
  }, [variant, colors]);
  const fontSize = scaled(12);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      style={({ pressed }) => [{
        paddingVertical: scaled(18),
        borderRadius: 999,
        alignItems: 'center',
        backgroundColor: look.bg,
        borderWidth: 1,
        borderColor: look.border,
        opacity: pressed ? 0.75 : 1,
      }, style]}
    >
      <Text style={{ fontFamily: family.ui.black, fontSize, letterSpacing: fontSize * 0.08, color: look.fg }}>{label}</Text>
    </Pressable>
  );
}

// ── Screen header ──────────────────────────────────────────────────────────
// Mono status row (left muted / right red or muted) over the 26px title.
export function ScreenHeader({ statusLeft, statusLeftAfter, statusRight, statusRightAccent = true, onStatusLeftPress, title, titleNode, right, children }: {
  statusLeft: string;
  /** Drawn right after the left status, e.g. the Charter square after a league name (F-175). */
  statusLeftAfter?: React.ReactNode;
  statusRight?: string;
  statusRightAccent?: boolean;
  onStatusLeftPress?: () => void;
  title?: string;
  titleNode?: React.ReactNode;
  right?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { colors, spacing, title: titleStyle } = useSimpleTheme();
  const left = statusLeftAfter ? (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <MonoLabel color={colors.text.muted}>{statusLeft}</MonoLabel>
      {statusLeftAfter}
    </View>
  ) : (
    <MonoLabel color={colors.text.muted}>{statusLeft}</MonoLabel>
  );
  return (
    <View style={{ paddingHorizontal: spacing.xl, gap: 6 }}>
      {/* wraps at large display sizes so neither status is cut off */}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', columnGap: 12, rowGap: 4 }}>
        {onStatusLeftPress ? (
          <Pressable onPress={onStatusLeftPress} hitSlop={12} accessibilityRole="button" accessibilityLabel={statusLeft.replace(/^[←→]\s*/, '')}>{left}</Pressable>
        ) : left}
        {statusRight ? (
          <MonoLabel color={statusRightAccent ? colors.primary : colors.text.muted} numberOfLines={1}>
            {statusRight}
          </MonoLabel>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        {titleNode ?? (
          <Text style={[titleStyle, { flex: 1, minWidth: 0 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{title}</Text>
        )}
        {right ? <View style={{ flexShrink: 0 }}>{right}</View> : null}
      </View>
      {children}
    </View>
  );
}

// ── Team-colour bar (28×3 on tiles, 20×3 in picker rows) ───────────────────
export function ColorBar({ color, width = 28 }: { color: string; width?: number }) {
  return <View style={{ width, height: 3, borderRadius: 2, backgroundColor: color }} />;
}
