import React, { useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
  TouchableOpacity,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, FONTS, BORDER_RADIUS } from '../config/constants';
import { useTheme } from '../hooks/useTheme';
import { useLayout } from '../hooks/useLayout';
import { aceMaxPrice } from '../utils/aceLine';

interface RulesGuideProps {
  visible: boolean;
  onClose: () => void;
}

/* ───────────────── section data ───────────────── */

interface RuleSection {
  id: string;
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  content: SectionBlock[];
}

type SectionBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'bullets'; items: string[] };

const SECTIONS: RuleSection[] = [
  {
    id: 'overview',
    icon: 'flag',
    title: 'How It Works',
    content: [
      {
        type: 'paragraph',
        text: 'Build a team of 5 F1 drivers and 1 constructor within a $1,000 budget. Your team earns fantasy points based on real race results throughout the season.',
      },
      { type: 'heading', text: 'Team Composition' },
      {
        type: 'bullets',
        items: [
          '5 drivers + 1 constructor per team',
          '$1,000 starting budget',
          'Drivers sign 1\u20136 race contracts (default 3), never past the season\u2019s last race',
          'Choose 1 Ace driver for double points',
        ],
      },
    ],
  },
  {
    id: 'scoring',
    icon: 'podium',
    title: 'Race Scoring',
    content: [
      {
        type: 'paragraph',
        text: 'Drivers earn fantasy points from two sources: standard F1 points (top 10) plus position bonus points (all 22 positions). Every classified finisher scores!',
      },
      { type: 'heading', text: 'Race Fantasy Points' },
      {
        type: 'table',
        headers: ['Pos', 'F1', 'Bonus', 'Total'],
        rows: [
          ['1st', '25', '+22', '47'],
          ['2nd', '18', '+21', '39'],
          ['3rd', '15', '+20', '35'],
          ['4th', '12', '+19', '31'],
          ['5th', '10', '+18', '28'],
          ['6th', '8', '+17', '25'],
          ['7th', '6', '+16', '22'],
          ['8th', '4', '+15', '19'],
          ['9th', '2', '+14', '16'],
          ['10th', '1', '+13', '14'],
          ['11th', '0', '+12', '12'],
          ['12th', '0', '+11', '11'],
          ['13th', '0', '+10', '10'],
          ['14th', '0', '+9', '9'],
          ['15th', '0', '+8', '8'],
          ['16th', '0', '+7', '7'],
          ['17th', '0', '+6', '6'],
          ['18th', '0', '+5', '5'],
          ['19th', '0', '+4', '4'],
          ['20th', '0', '+3', '3'],
          ['21st', '0', '+2', '2'],
          ['22nd', '0', '+1', '1'],
        ],
      },
      { type: 'heading', text: 'Qualifying Points' },
      {
        type: 'paragraph',
        text: 'After qualifying ends, all drivers earn half-rate position bonus points. Scored on ALL weekends (including sprint weekends).',
      },
      {
        type: 'table',
        headers: ['Pos', 'Pts', 'Pos', 'Pts'],
        rows: [
          ['P1', '5', 'P7', '4'],
          ['P2', '5', 'P8', '3'],
          ['P3', '5', 'P9', '3'],
          ['P4', '4', 'P10', '3'],
          ['P5', '4', 'P11\u201316', '1\u20132'],
          ['P6', '4', 'P17+', '0'],
        ],
      },
      { type: 'heading', text: 'Sprint Points (Top 8)' },
      {
        type: 'paragraph',
        text: 'Sprint races are scored independently after the sprint ends on Saturday. A shorter race with smaller rewards.',
      },
      {
        type: 'table',
        headers: ['Pos', 'Pts', 'Pos', 'Pts'],
        rows: [
          ['1st', '5', '5th', '2'],
          ['2nd', '4', '6th', '2'],
          ['3rd', '3', '7th', '1'],
          ['4th', '3', '8th', '1'],
        ],
      },
      {
        type: 'bullets',
        items: [
          'Sprint DNF/DSQ: \u22123 pts (less than race DNF)',
          'Ace 2\u00D7 applies to sprint points',
          'Sprint weekends are marked on the calendar',
        ],
      },
      { type: 'heading', text: 'Bonuses & Penalties' },
      {
        type: 'table',
        headers: ['Event', 'Points'],
        rows: [
          ['Fastest Lap (top 10 only)', '+1'],
          ['Per position gained', '+1'],
          ['Per position lost', '\u22121'],
          ['DNF (Did Not Finish)', '\u22125'],
          ['DSQ (Disqualified)', '\u22125'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Constructor scoring: sum of both drivers\u2019 race finish points and position bonuses, plus qualifying and sprint points for both drivers.',
      },
    ],
  },
  {
    id: 'ace',
    icon: 'diamond',
    title: 'Ace Driver',
    content: [
      {
        type: 'paragraph',
        text: 'Select one driver or constructor as your Ace before each race weekend. Your Ace scores 2\u00D7 points from qualifying, sprint, and race results.',
      },
      { type: 'heading', text: 'Rules' },
      {
        type: 'bullets',
        // F-198: the ace line is read when the guide is shown, not when the file loads
        get items() {
          return [
            `Only drivers/constructors priced $${aceMaxPrice()} or under can be Ace`,
            'Ace doubles qualifying + sprint + race points (not loyalty bonus)',
            `If your Ace\u2019s price rises above $${aceMaxPrice()}, they lose Ace status`,
            'One Ace total per team (driver OR constructor)',
          ];
        },
      },
    ],
  },
  {
    id: 'loyalty',
    icon: 'heart',
    title: 'Loyalty Bonus',
    content: [
      {
        type: 'paragraph',
        text: 'Hold drivers longer to earn increasing loyalty bonus points each race. The longer you keep a driver, the bigger the reward.',
      },
      {
        type: 'table',
        headers: ['Races Held', 'Bonus / Race'],
        rows: [
          ['1 \u2013 3', '+1 pt'],
          ['4 \u2013 6', '+2 pts'],
          ['7+', '+3 pts'],
          ['Full season (24)', '+100 pts total'],
        ],
      },
      { type: 'heading', text: 'Example' },
      {
        type: 'bullets',
        items: [
          'Hold 3 races: 3 \u00D7 1 = 3 bonus pts',
          'Hold 5 races: (3 \u00D7 1) + (2 \u00D7 2) = 7 bonus pts',
          'Hold 10 races: (3 \u00D7 1) + (3 \u00D7 2) + (4 \u00D7 3) = 21 bonus pts',
        ],
      },
    ],
  },
  {
    id: 'contracts',
    icon: 'document-text',
    title: 'Contracts & Transfers',
    content: [
      {
        type: 'paragraph',
        text: 'When you sign a driver, you choose a contract length of 1\u20136 races (default 3). A contract can\u2019t run past the last race of the season, so near the end the longest contract is the number of races left. When a contract expires, that driver is locked out for 1 race.',
      },
      { type: 'heading', text: 'Contract Expiry' },
      {
        type: 'bullets',
        items: [
          'When a driver\u2019s contract ends, they\u2019re auto-sold at market price',
          'The driver is locked out for 1 race (can\u2019t re-sign immediately)',
          'Your earned points are banked safely',
          'Budget from the sale is returned to you',
        ],
      },
      { type: 'heading', text: 'Selling Early' },
      {
        type: 'bullets',
        items: [
          'You can sell before a contract expires',
          'Early termination fee: 3% of price \u00D7 races remaining',
          'Example: $200 driver with 2 races left = $12 fee',
        ],
      },
      { type: 'heading', text: 'Six in a Row' },
      {
        type: 'bullets',
        items: [
          'A driver can be on your team for at most 6 races in a row',
          'Selling and re-signing before the next race doesn\u2019t restart the count',
          'After 6 in a row, the driver is locked out for 1 race',
        ],
      },
    ],
  },
  {
    id: 'autofill',
    icon: 'flash',
    title: 'Auto-Fill',
    content: [
      {
        type: 'paragraph',
        text: 'When a contract expires the seat stays open so you can choose the replacement. If a seat is still empty when the weekend locks, Undercut fills it for you so you never miss scoring.',
      },
      { type: 'heading', text: 'How It Works' },
      {
        type: 'bullets',
        items: [
          'Expired contracts free the seat and return the sale price to your bank',
          'Open seats stay open until the weekend locks (you get reminders)',
          'At the lock, empty seats are filled with the best-value combination your bank can afford \u2014 highest points per race over the last 5 rounds',
          'Auto-filled drivers are marked as reserve picks and can be sold with no fee',
          'Same applies if you\u2019re missing a constructor',
          'Locked-out drivers are never auto-filled',
        ],
      },
    ],
  },
  {
    id: 'lockout',
    icon: 'lock-closed',
    title: 'Lockout',
    content: [
      { type: 'heading', text: 'Team Lockout' },
      {
        type: 'paragraph',
        text: 'Your team locks before each race weekend so you can\u2019t make changes during the event.',
      },
      {
        type: 'bullets',
        items: [
          'Normal weekend: locks at FP3 start',
          'Sprint weekend: locks at Sprint Qualifying start',
          'Teams unlock after the race is marked complete',
        ],
      },
      { type: 'heading', text: 'Driver Lockout' },
      {
        type: 'paragraph',
        text: 'When a driver\u2019s contract expires, or after 6 races in a row on your team, they can\u2019t be re-signed for 1 race. This prevents exploiting short contracts for free loyalty resets.',
      },
    ],
  },
  {
    id: 'prices',
    icon: 'trending-up',
    title: 'Price Changes',
    content: [
      {
        type: 'paragraph',
        text: 'Driver prices update after each race based on performance. Prices are grouped by tier \u2014 expensive drivers have bigger price swings.',
      },
      { type: 'heading', text: 'Price Tiers' },
      {
        type: 'table',
        headers: ['Tier', 'Price Range'],
        rows: [
          ['A-Tier', 'Over $240'],
          ['B-Tier', '$121 \u2013 $240'],
          ['C-Tier', '$120 or under'],
        ],
      },
      { type: 'heading', text: 'Price Adjustments' },
      {
        type: 'table',
        headers: ['Rating', 'A', 'B', 'C'],
        rows: [
          ['Great', '+$36', '+$24', '+$12'],
          ['Good', '+$12', '+$7', '+$5'],
          ['Poor', '\u2212$12', '\u2212$7', '\u2212$5'],
          ['Terrible', '\u2212$36', '\u2212$24', '\u2212$12'],
        ],
      },
      {
        type: 'bullets',
        items: [
          'Min price: $5 \u2014 Max price: $700',
          'Price increases are dampened above $400',
          'DNF causes an additional price penalty (up to \u2212$24 for lap 1 DNF)',
        ],
      },
    ],
  },
  {
    id: 'leagues',
    icon: 'trophy',
    title: 'Leagues',
    content: [
      {
        type: 'paragraph',
        text: 'Create or join leagues to compete against friends. Share an invite code and track standings on the leaderboard all season.',
      },
      { type: 'heading', text: 'Features' },
      {
        type: 'bullets',
        items: [
          '22 members free; the owner can add 3 more at a time',
          'League owner can post announcements',
          'Co-admins can help manage the league',
          'Invite friends via a shareable code',
          'Leaderboard tracks total points across all races',
        ],
      },
    ],
  },
  {
    id: 'bonuses',
    icon: 'star',
    title: 'Special Bonuses',
    content: [
      { type: 'heading', text: 'Hot Hand Bonus' },
      {
        type: 'paragraph',
        text: 'Newly signed drivers earn bonus points in their first race with you.',
      },
      {
        type: 'bullets',
        items: [
          'Podium finish (P1\u2013P3): +15 pts',
          '15+ points scored: +10 pts',
        ],
      },
      { type: 'heading', text: 'Value Capture Bonus' },
      {
        type: 'paragraph',
        text: 'Earn points when you sell a driver for profit.',
      },
      {
        type: 'bullets',
        items: [
          '+5 pts per $10 of profit',
          'Example: Sell for $30 profit = +15 pts',
        ],
      },
      { type: 'heading', text: 'Stale Roster Penalty' },
      {
        type: 'paragraph',
        text: 'Make transfers regularly to avoid a points penalty.',
      },
      {
        type: 'bullets',
        items: [
          'No transfer for 5+ races: \u22125 pts per additional race',
          'Resets when you make any transfer',
        ],
      },
    ],
  },
];

/* ───────────────── component ───────────────── */

export function RulesGuide({ visible, onClose }: RulesGuideProps) {
  const theme = useTheme();
  const scrollRef = useRef<ScrollView>(null);
  const [activeSection, setActiveSection] = useState(0);
  const sectionOffsets = useRef<number[]>([]);

  const handleChipPress = (index: number) => {
    setActiveSection(index);
    const y = sectionOffsets.current[index];
    if (y != null) {
      scrollRef.current?.scrollTo({ y: y - 60, animated: true });
    }
  };

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        {/* Header */}
        <View style={[styles.header, { backgroundColor: theme.surface }]}>
          <Text style={styles.headerTitle}>Rules & Scoring</Text>
          <TouchableOpacity onPress={onClose} style={styles.closeButton}>
            <Ionicons name="close" size={24} color={COLORS.text.primary} />
          </TouchableOpacity>
        </View>

        {/* Section chips */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={[styles.chipBar, { backgroundColor: theme.surface }]}
          contentContainerStyle={styles.chipBarContent}
        >
          {SECTIONS.map((s, i) => (
            <TouchableOpacity
              key={s.id}
              style={[styles.chip, { backgroundColor: theme.card }, i === activeSection && [styles.chipActive, { backgroundColor: theme.primary, borderColor: theme.primary }]]}
              onPress={() => handleChipPress(i)}
            >
              <Ionicons
                name={s.icon}
                size={14}
                color={i === activeSection ? COLORS.text.inverse : COLORS.text.secondary}
              />
              <Text
                style={[styles.chipText, i === activeSection && styles.chipTextActive]}
              >
                {s.title}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* Content */}
        <ScrollView
          ref={scrollRef}
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          showsVerticalScrollIndicator={false}
          onScroll={(e) => {
            const y = e.nativeEvent.contentOffset.y + 80;
            let idx = 0;
            for (let i = sectionOffsets.current.length - 1; i >= 0; i--) {
              if (sectionOffsets.current[i] <= y) {
                idx = i;
                break;
              }
            }
            if (idx !== activeSection) setActiveSection(idx);
          }}
          scrollEventThrottle={64}
        >
          {SECTIONS.map((section, sIdx) => (
            <View
              key={section.id}
              onLayout={(e) => {
                sectionOffsets.current[sIdx] = e.nativeEvent.layout.y;
              }}
              style={styles.section}
            >
              {/* Section header */}
              <View style={styles.sectionHeader}>
                <View style={[styles.sectionIconCircle, { backgroundColor: theme.primary + '20' }]}>
                  <Ionicons name={section.icon} size={20} color={theme.primary} />
                </View>
                <Text style={styles.sectionTitle}>{section.title}</Text>
              </View>

              {/* Section blocks */}
              {section.content.map((block, bIdx) => {
                switch (block.type) {
                  case 'paragraph':
                    return (
                      <Text key={bIdx} style={styles.paragraph}>
                        {block.text}
                      </Text>
                    );
                  case 'heading':
                    return (
                      <Text key={bIdx} style={styles.subheading}>
                        {block.text}
                      </Text>
                    );
                  case 'bullets':
                    return (
                      <View key={bIdx} style={styles.bulletList}>
                        {block.items.map((item, iIdx) => (
                          <View key={iIdx} style={styles.bulletRow}>
                            <Text style={[styles.bulletDot, { color: theme.primary }]}>{'\u2022'}</Text>
                            <Text style={styles.bulletText}>{item}</Text>
                          </View>
                        ))}
                      </View>
                    );
                  case 'table':
                    return (
                      <View key={bIdx} style={styles.table}>
                        {/* Header row */}
                        <View style={[styles.tableRow, styles.tableHeaderRow, { backgroundColor: theme.card }]}>
                          {block.headers.map((h, hIdx) => (
                            <Text
                              key={hIdx}
                              style={[
                                styles.tableCell,
                                styles.tableHeaderCell,
                                { flex: 1 },
                              ]}
                            >
                              {h}
                            </Text>
                          ))}
                        </View>
                        {/* Data rows */}
                        {block.rows.map((row, rIdx) => (
                          <View
                            key={rIdx}
                            style={[
                              styles.tableRow,
                              rIdx % 2 === 1 && [styles.tableRowAlt, { backgroundColor: theme.surface }],
                            ]}
                          >
                            {row.map((cell, cIdx) => (
                              <Text
                                key={cIdx}
                                style={[styles.tableCell, { flex: 1 }]}
                              >
                                {cell}
                              </Text>
                            ))}
                          </View>
                        ))}
                      </View>
                    );
                  default:
                    return null;
                }
              })}
            </View>
          ))}

          <View style={{ height: 60 }} />
        </ScrollView>
      </View>
    </Modal>
  );
}

/* ───────────────── styles ───────────────── */

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 52,
    paddingBottom: SPACING.md,
    paddingHorizontal: SPACING.lg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border.default,
  },
  headerTitle: {
    fontSize: FONTS.sizes.xl,
    fontWeight: '700',
    color: COLORS.text.primary,
  },
  closeButton: {
    padding: SPACING.xs,
  },

  /* chip bar */
  chipBar: {
    maxHeight: 48,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border.default,
  },
  chipBarContent: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    gap: SPACING.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs + 2,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1,
    borderColor: COLORS.border.default,
  },
  chipActive: {
    borderColor: COLORS.primary,
  },
  chipText: {
    fontSize: FONTS.sizes.sm,
    fontWeight: '600',
    color: COLORS.text.secondary,
  },
  chipTextActive: {
    color: COLORS.text.inverse,
  },

  /* body */
  body: {
    flex: 1,
  },
  bodyContent: {
    padding: SPACING.lg,
  },

  /* sections */
  section: {
    marginBottom: SPACING.xl,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    marginBottom: SPACING.md,
  },
  sectionIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primary + '20',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionTitle: {
    fontSize: FONTS.sizes.lg,
    fontWeight: '700',
    color: COLORS.text.primary,
  },

  /* text blocks */
  paragraph: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    lineHeight: 22,
    marginBottom: SPACING.md,
  },
  subheading: {
    fontSize: FONTS.sizes.md,
    fontWeight: '700',
    color: COLORS.text.primary,
    marginTop: SPACING.sm,
    marginBottom: SPACING.sm,
  },

  /* bullets */
  bulletList: {
    marginBottom: SPACING.md,
    gap: SPACING.xs + 2,
  },
  bulletRow: {
    flexDirection: 'row',
    paddingLeft: SPACING.xs,
  },
  bulletDot: {
    fontSize: FONTS.sizes.md,
    color: COLORS.primary,
    width: 16,
    lineHeight: 22,
  },
  bulletText: {
    flex: 1,
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    lineHeight: 22,
  },

  /* tables */
  table: {
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border.default,
    overflow: 'hidden',
    marginBottom: SPACING.md,
  },
  tableRow: {
    flexDirection: 'row',
  },
  tableRowAlt: {},
  tableHeaderRow: {},
  tableCell: {
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text.secondary,
  },
  tableHeaderCell: {
    fontWeight: '700',
    color: COLORS.text.primary,
    fontSize: FONTS.sizes.sm,
  },
});
