import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, layout, radii, spacing, type } from '../theme';

export default function StudioHeader({ active, skill }: { active: 'record' | 'session'; skill?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.shell, { paddingTop: insets.top }]}>
      <View style={styles.inner}>
        <View style={styles.brand} accessibilityLabel="Shazam for Skills">
          <View style={styles.mark} aria-hidden>
            <View style={[styles.stroke, { height: 12 }]} />
            <View style={[styles.stroke, { height: 23 }]} />
            <View style={[styles.stroke, { height: 16 }]} />
          </View>
          <Text style={styles.wordmark}>shazam<Text style={styles.brandSuffix}> / skills</Text></Text>
        </View>
        <View style={styles.tabs}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: active === 'record' }}
            style={({ pressed }) => [styles.tab, active === 'record' && styles.activeTab, pressed && styles.pressed]}
            onPress={() => active !== 'record' && router.dismissTo('/')}>
            <Text style={[styles.tabText, active === 'record' && styles.activeText]}>Record</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: active === 'session' }}
            style={({ pressed }) => [styles.tab, active === 'session' && styles.activeTab, pressed && styles.pressed]}
            onPress={() => active !== 'session' && router.push({ pathname: '/session', params: { skill } })}>
            <Text style={[styles.tabText, active === 'session' && styles.activeText]}>Sessions</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { backgroundColor: colors.panel, borderBottomWidth: 1, borderBottomColor: colors.line },
  inner: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', paddingHorizontal: layout.screenGutter, minHeight: 86, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap', paddingVertical: spacing.md },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { width: 34, height: 34, backgroundColor: colors.accent, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  stroke: { width: 3, borderRadius: 2, backgroundColor: colors.onInk, transform: [{ rotate: '18deg' }] },
  wordmark: { ...type.headline, fontSize: 19, letterSpacing: -0.7 },
  brandSuffix: { fontWeight: '400', color: colors.slate },
  tabs: { flexDirection: 'row', gap: 2 },
  tab: { minHeight: layout.minTouchTarget, justifyContent: 'center', paddingHorizontal: 13, borderRadius: radii.button },
  activeTab: { backgroundColor: colors.accentSoft },
  tabText: { ...type.label, fontSize: 14 },
  activeText: { color: colors.accent },
  pressed: { opacity: 0.65 },
});
