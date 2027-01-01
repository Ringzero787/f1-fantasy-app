import React, { useEffect, useRef } from 'react';
import { View, Text, Pressable, Platform, Animated } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { teamAccent } from '../theme/simpleTheme';
import { MonoLabel, ColorBar } from './GridBits';
import { signedScore } from './liveScore';
import { openSlotLook } from './openSlotLook';
import type { GridTile as Tile } from './tileState';

export const TILE_HEIGHT = 132;

interface Props {
  tile: Tile;
  locked: boolean;
  aceLocked: boolean;
  readOnly?: boolean;
  onOpenSlot?: (slot: 'driver' | 'constructor') => void;
  onToggleAce?: (tile: Tile) => void;
  /** tap a filled tile → detail sheet */
  onOpen?: (tile: Tile) => void;
  /** the team has no Ace yet: the ACE pills turn red to ask for one */
  aceNeeded?: boolean;
  /** F-129: the pick's running race score while the race is live (Ace already doubled); the trend corner shows it instead of last race */
  live?: number | null;
}

// One cell of the Team grid: driver, constructor (red outline) or open slot.
export const GridTile = React.memo(function GridTile({ tile, locked, aceLocked, readOnly, onOpenSlot, onToggleAce, onOpen, aceNeeded, live }: Props) {
  const { colors, family, scaled, mono } = useSimpleTheme();
  const height = scaled(TILE_HEIGHT);
  const pad = scaled(14);

  if (tile.kind === 'empty') {
    const disabled = locked || readOnly;
    const look = openSlotLook(colors, !!disabled);
    const plus = scaled(28);
    return (
      <Pressable
        onPress={disabled ? undefined : () => onOpenSlot?.(tile.slot)}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={tile.slot === 'driver' ? 'Add driver' : 'Add constructor'}
        accessibilityState={{ disabled: !!disabled }}
        style={({ pressed }) => ({
          height,
          borderRadius: 18,
          borderWidth: look.borderWidth,
          borderStyle: 'dashed',
          borderColor: look.borderColor,
          backgroundColor: look.backgroundColor,
          padding: pad,
          paddingBottom: scaled(12),
          justifyContent: 'space-between',
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <MonoLabel color={look.label} style={{ letterSpacing: scaled(11) * 0.14 }}>
          {tile.slot === 'driver' ? 'DRIVER' : 'TEAM'}
        </MonoLabel>
        <View style={{ gap: 6 }}>
          {look.ring ? (
            <View style={{ width: plus, height: plus, borderRadius: plus / 2, borderWidth: 1.5, borderColor: look.accent, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontFamily: family.ui.black, fontSize: scaled(18), lineHeight: scaled(20), color: look.accent }}>+</Text>
            </View>
          ) : (
            <Text style={{ fontFamily: family.ui.black, fontSize: scaled(22), lineHeight: scaled(22), color: look.accent }}>+</Text>
          )}
          <Text style={{ fontFamily: family.ui.black, fontSize: scaled(11), lineHeight: scaled(13), letterSpacing: scaled(11) * 0.06, textTransform: 'uppercase', color: look.label }}>
            {tile.slot === 'driver' ? 'Add driver' : 'Add constructor'}
          </Text>
        </View>
      </Pressable>
    );
  }

  const isCtor = tile.kind === 'constructor';
  const accent = teamAccent(tile.constructorId);
  const trendColor = tile.trend.trend === 'up' ? colors.positive : tile.trend.trend === 'down' ? colors.primary : colors.text.muted;
  const dotColor = (d: 'on' | 'off' | 'last') => d === 'on' ? colors.text.primary : d === 'last' ? colors.primary : colors.borderStrong;
  // Offer the Ace pill only on picks allowed to be Ace (price cap); the current Ace can always be cleared.
  const canAce = !readOnly && !aceLocked && !!onToggleAce && (tile.ace || tile.aceEligible);

  return (
    <Pressable
      onPress={onOpen ? () => onOpen(tile) : undefined}
      disabled={!onOpen}
      // On web a role of button renders a <button>, which may not contain the ACE pill's button.
      accessibilityRole={onOpen && Platform.OS !== 'web' ? 'button' : undefined}
      accessibilityHint={onOpen ? 'Opens stats' : undefined}
      style={({ pressed }) => ({
        opacity: pressed ? 0.8 : 1,
        height,
        borderRadius: 18,
        backgroundColor: isCtor ? colors.surface : colors.card,
        borderWidth: 1,
        borderColor: isCtor ? colors.primary : colors.card,
        padding: pad,
        paddingBottom: scaled(12),
        justifyContent: 'space-between',
        overflow: 'hidden',
      })}
      accessibilityLabel={live != null ? `${tile.name}, ${tile.pts} points, live ${signedScore(live)} this race so far, running score` : `${tile.name}, ${tile.pts} points`}
    >
      {/* top row: number / TEAM · AUTO · ACE — season pts */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        {/* a pill that does not fit beside the number goes under it */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, rowGap: 2, flexShrink: 1 }}>
          {/* the car number in the team's colour, large enough to read at a glance (F-228) */}
          <MonoLabel
            color={isCtor ? colors.primary : accent}
            size={isCtor ? undefined : 22}
            style={isCtor ? { letterSpacing: scaled(11) * 0.14 } : { letterSpacing: 0, lineHeight: scaled(24), fontFamily: family.mono.bold }}
          >
            {isCtor ? 'TEAM' : tile.tag}
          </MonoLabel>
          {tile.auto ? <Pill label="AUTO" fg={colors.primary} bg="transparent" border={colors.primary} /> : null}
          {tile.ace || canAce ? (
            <Pressable
              onPress={canAce ? () => onToggleAce?.(tile) : undefined}
              disabled={!canAce}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={tile.ace ? 'Ace, tap to clear' : 'Set as ace'}
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              {tile.ace
                ? <Pill label="ACE" fg="#F2F2F2" bg={colors.primary} border={colors.primary} />
                : <Pill label="ACE" fg={aceNeeded ? colors.primary : colors.borderStrong} bg="transparent" border={aceNeeded ? colors.primary : colors.borderStrong} />}
            </Pressable>
          ) : null}
        </View>
        <Text style={mono(13)}>{tile.pts}</Text>
      </View>

      {/* bottom: name · colour bar + dots · trend */}
      <View style={{ gap: 6 }}>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.55}
          style={{
            fontFamily: family.ui.black,
            fontSize: scaled(tile.nameSize),
            lineHeight: scaled(tile.nameSize),
            letterSpacing: -scaled(tile.nameSize) * 0.04,
            textTransform: 'uppercase',
            color: colors.text.primary,
          }}
        >
          {tile.name}
        </Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <ColorBar color={accent} width={scaled(28)} />
            <View style={{ flexDirection: 'row', gap: 3 }}>
              {tile.dots.dots.map((d, i) => (
                <View key={i} style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: dotColor(d) }} />
              ))}
            </View>
          </View>
          {live != null ? (
            <LiveScore value={live} />
          ) : (
            <Text style={[mono(11), { color: trendColor }]} numberOfLines={1}>
              {tile.trend.glyph} {tile.trend.last ?? '–'}
            </Text>
          )}
        </View>
      </View>
    </Pressable>
  );
});

/**
 * F-129: the running race score in the trend corner while the race is live, with a slowly pulsing
 * dot so the number reads as moving rather than settled. Negative when the pick has lost places.
 */
function LiveScore({ value }: { value: number }) {
  const { colors, mono } = useSimpleTheme();
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.25, duration: 900, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  const tone = value < 0 ? colors.negative : colors.positive;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone, opacity: pulse }} />
      <Text style={[mono(11, 'bold'), { color: tone }]} numberOfLines={1}>
        LIVE {signedScore(value)}
      </Text>
    </View>
  );
}

function Pill({ label, fg, bg, border }: { label: string; fg: string; bg: string; border: string }) {
  const { family, scaled } = useSimpleTheme();
  const fontSize = scaled(9);
  return (
    <View style={{ borderRadius: 999, borderWidth: 1, borderColor: border, backgroundColor: bg, paddingHorizontal: 6, paddingVertical: 2 }}>
      <Text style={{ fontFamily: family.mono.bold, fontSize, letterSpacing: fontSize * 0.12, lineHeight: fontSize + 2, color: fg }}>{label}</Text>
    </View>
  );
}
