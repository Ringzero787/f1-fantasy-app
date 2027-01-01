import React, { useMemo, useState } from 'react';
import { View, Text, Modal, TouchableOpacity, StyleSheet, Linking, Platform } from 'react-native';
import Constants from 'expo-constants';
import { useRemoteConfigStore } from '../store/remoteConfig.store';
import { COLORS, SPACING, FONTS, BORDER_RADIUS } from '../config/constants';
import { storeUrlsFor } from '../config/storeLinks';
import { isAmazonBuild } from '../utils/storeDetection';
import { updateGate } from '../utils/updateGate';

/**
 * Launch-time version gate, driven by the config/app remote-config doc.
 * FAILS OPEN: with no doc / unparseable versions, nothing is shown — a config
 * glitch can never lock players out. Renders nothing in the common case.
 *
 *   current < minVersion    → blocking "Update required" (no dismiss)
 *   current < latestVersion → one-time dismissible "Update available" banner
 *   device below minOs      → nothing: it could not install the update (F-161)
 */
export function AppUpdateGate() {
  const appConfig = useRemoteConfigStore((s) => s.appConfig);
  const [softDismissed, setSoftDismissed] = useState(false);

  const current = Constants.expoConfig?.version ?? null;

  const { mode, message } = useMemo(
    () => updateGate(current, appConfig, Platform.OS, Platform.Version),
    [current, appConfig],
  );

  // F-157: this build's own store (Play, App Store or Amazon), trying each link until one opens
  const openStore = async () => {
    for (const url of storeUrlsFor(Platform.OS, isAmazonBuild, appConfig)) {
      try { await Linking.openURL(url); return; } catch { /* next */ }
    }
  };

  if (mode === 'none') return null;
  if (mode === 'soft' && softDismissed) return null;

  const forced = mode === 'force';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!forced) setSoftDismissed(true); }}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <Text style={styles.title}>{forced ? 'Update Required' : 'Update Available'}</Text>
          <Text style={styles.body}>{message}</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={openStore} activeOpacity={0.8}>
            <Text style={styles.primaryBtnText}>Update Now</Text>
          </TouchableOpacity>
          {!forced && (
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setSoftDismissed(true)} activeOpacity={0.7}>
              <Text style={styles.secondaryBtnText}>Later</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: COLORS.surface,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.lg,
    alignItems: 'center',
  },
  title: {
    fontSize: FONTS.sizes.xl,
    fontWeight: '700',
    color: COLORS.text.primary,
    marginBottom: SPACING.sm,
    textAlign: 'center',
  },
  body: {
    fontSize: FONTS.sizes.md,
    color: COLORS.text.secondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: SPACING.lg,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.xl,
    borderRadius: BORDER_RADIUS.md,
    width: '100%',
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#03242b',
    fontWeight: '700',
    fontSize: FONTS.sizes.md,
  },
  secondaryBtn: {
    marginTop: SPACING.sm,
    paddingVertical: SPACING.sm,
  },
  secondaryBtnText: {
    color: COLORS.text.secondary,
    fontSize: FONTS.sizes.sm,
  },
});
