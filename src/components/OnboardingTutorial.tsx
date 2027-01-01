import React, { useRef, useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  FlatList,
  TouchableOpacity,
  type ListViewToken,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS, SPACING, FONTS, BORDER_RADIUS, GRADIENTS, SHADOWS } from '../config/constants';
import { useTheme } from '../hooks/useTheme';
import { useLayout } from '../hooks/useLayout';
import { aceMaxPrice } from '../utils/aceLine';

interface OnboardingTutorialProps {
  visible: boolean;
  onComplete: () => void;
}

interface Slide {
  id: string;
  title: string;
  body: string;
  icon: keyof typeof Ionicons.glyphMap;
}

// F-198: the ace line is read when the slide is shown, not when the file loads.
const SLIDES: Slide[] = [
  {
    id: '1',
    title: 'Welcome to Undercut',
    body: 'Build your dream F1 team and compete against friends all season long.',
    icon: 'flag',
  },
  {
    id: '2',
    title: 'Build Your Team',
    body: 'Pick 5 drivers and 1 constructor within a $1,000 budget. Prices change after every race based on real performance.',
    icon: 'people',
  },
  {
    id: '3',
    title: 'Set Your Ace',
    get body() { return `Choose one driver as your Ace for 2\u00D7 points each race. Only drivers $${aceMaxPrice()} or under qualify \u2014 find the hidden gems.`; },
    icon: 'diamond',
  },
  {
    id: '4',
    title: 'Contracts & Loyalty',
    body: 'Sign drivers to 1\u20135 race contracts. When a contract expires, that seat is locked for 1 race. Hold drivers longer to earn loyalty bonuses \u2014 up to +3 extra points per race.',
    icon: 'document-text',
  },
  {
    id: '5',
    title: 'Earn Points Automatically',
    body: 'Your team earns fantasy points from every real F1 race and sprint \u2014 no sign-up needed per race. Just build your team and the points roll in.',
    icon: 'flash',
  },
  {
    id: '6',
    title: 'Join a League',
    body: 'Create or join a league with friends. Share an invite code and battle it out on the leaderboard all season.',
    icon: 'trophy',
  },
  {
    id: '7',
    title: "You're Ready",
    body: 'Head to the Market to build your team, then check the Calendar for the next race. Your home screen will show when you\u2019re entered. Let\u2019s go!',
    icon: 'rocket',
  },
];

export function OnboardingTutorial({ visible, onComplete }: OnboardingTutorialProps) {
  const theme = useTheme();
  const { screenWidth: SCREEN_WIDTH } = useLayout();
  const flatListRef = useRef<FlatList>(null);
  const [currentIndex, setCurrentIndex] = useState(0);

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ListViewToken[] }) => {
      if (viewableItems.length > 0 && viewableItems[0].index != null) {
        setCurrentIndex(viewableItems[0].index);
      }
    },
    []
  );

  const viewabilityConfig = useRef({ viewAreaCoveragePercentThreshold: 50 }).current;

  const handleNext = () => {
    if (currentIndex < SLIDES.length - 1) {
      flatListRef.current?.scrollToIndex({ index: currentIndex + 1, animated: true });
    }
  };

  const renderSlide = ({ item }: { item: Slide }) => (
    <View style={[styles.slide, { width: SCREEN_WIDTH }]}>
      <View style={styles.slideContent}>
        <View style={[styles.iconCircle, { backgroundColor: theme.primary + '20' }]}>
          <Ionicons name={item.icon} size={64} color={theme.primary} />
        </View>
        <Text style={styles.title}>{item.title}</Text>
        <Text style={styles.body}>{item.body}</Text>
      </View>
    </View>
  );

  const isLastSlide = currentIndex === SLIDES.length - 1;

  return (
    <Modal visible={visible} animationType="fade" statusBarTranslucent>
      <View style={[styles.container, { backgroundColor: theme.background }]}>
        {/* Slides */}
        <FlatList
          ref={flatListRef}
          data={SLIDES}
          renderItem={renderSlide}
          keyExtractor={(item) => item.id}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          bounces={false}
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig}
          getItemLayout={(_, index) => ({
            length: SCREEN_WIDTH,
            offset: SCREEN_WIDTH * index,
            index,
          })}
        />

        {/* Bottom section */}
        <View style={styles.bottomSection}>
          {/* Dot indicators */}
          <View style={styles.dotsContainer}>
            {SLIDES.map((_, index) => (
              <View
                key={index}
                style={[
                  styles.dot,
                  index === currentIndex ? [styles.dotActive, { backgroundColor: theme.primary }] : styles.dotInactive,
                ]}
              />
            ))}
          </View>

          {/* Action button */}
          {isLastSlide ? (
            <TouchableOpacity onPress={onComplete} activeOpacity={0.85} style={styles.buttonWrapper} testID="onboarding-get-started">
              <LinearGradient
                colors={theme.gradients.primary as unknown as [string, string]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={[styles.actionButton, theme.shadows.glow]}
              >
                <Text style={styles.actionButtonText}>Get Started</Text>
              </LinearGradient>
            </TouchableOpacity>
          ) : (
            <>
              <TouchableOpacity
                onPress={handleNext}
                activeOpacity={0.85}
                style={[styles.actionButton, styles.nextButton, { backgroundColor: theme.primary, ...theme.shadows.glow }]}
              >
                <Text style={styles.nextButtonText}>Next</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={onComplete} style={styles.bottomSkip} testID="onboarding-skip">
                <Text style={styles.bottomSkipText}>Skip Tutorial</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  skipButton: {
    position: 'absolute',
    top: 56,
    right: SPACING.lg,
    zIndex: 10,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
  },
  skipText: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.muted,
    fontWeight: '500',
  },
  slide: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: SPACING.xxl,
  },
  slideContent: {
    alignItems: 'center',
    maxWidth: 320,
  },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: COLORS.primary + '20',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.xl,
  },
  title: {
    fontSize: FONTS.sizes.xxl,
    fontWeight: 'bold',
    color: COLORS.text.primary,
    textAlign: 'center',
    marginBottom: SPACING.md,
  },
  body: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    textAlign: 'center',
    lineHeight: 22,
  },
  bottomSection: {
    paddingBottom: 50,
    paddingHorizontal: SPACING.xl,
    alignItems: 'center',
    gap: SPACING.xl,
  },
  dotsContainer: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotActive: {
    backgroundColor: COLORS.primary,
    width: 24,
  },
  dotInactive: {
    backgroundColor: COLORS.gray[600],
  },
  buttonWrapper: {
    width: '100%',
  },
  actionButton: {
    width: '100%',
    paddingVertical: SPACING.lg,
    borderRadius: BORDER_RADIUS.button,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 52,
  },
  actionButtonText: {
    fontSize: FONTS.sizes.lg,
    fontWeight: '600',
    color: COLORS.text.inverse,
    letterSpacing: 0.3,
  },
  nextButton: {
    backgroundColor: COLORS.primary,
    ...SHADOWS.glow,
  },
  nextButtonText: {
    fontSize: FONTS.sizes.lg,
    fontWeight: '600',
    color: COLORS.text.inverse,
    letterSpacing: 0.3,
  },
  bottomSkip: {
    paddingVertical: SPACING.md,
  },
  bottomSkipText: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.muted,
    fontWeight: '500',
  },
});
