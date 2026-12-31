import React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { freshnessLabel, useConnectionStore } from '../../store/connection.store';
import { MonoLabel } from './GridBits';

/** F-216: "OFFLINE · UPDATED 2 H AGO" over saved data; nothing at all when the data is fresh. */
export const GridFreshness = React.memo(function GridFreshness({ style }: { style?: StyleProp<TextStyle> }) {
  const { colors } = useSimpleTheme();
  const offline = useConnectionStore((s) => s.offline);
  const at = useConnectionStore((s) => s.lastServerAt);
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [offline, at]);
  const label = freshnessLabel(offline, at, now);
  return label ? <MonoLabel color={colors.text.muted} style={style}>{label}</MonoLabel> : null;
});
