import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, layout, radii, spacing, type } from '../theme';

export default function StudioHeader({ active, skill }: { active: 'record' | 'session'; skill?: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.shell, { paddingTop: insets.top }]}>
      <View style={styles.inner}>
        <View style={styles.brand} accessibilityLabel="Skill Issue">
          <View style={styles.mark} aria-hidden>
            <View style={styles.ghostLimb} />
            <View style={styles.limb} />
            <View style={styles.joint} />
          </View>
          <Text style={styles.wordmark}>skill<Text style={styles.brandSuffix}> issue</Text></Text>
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
  // Scaled-down twin of the app icon (app/assets/icon): a measured limb in
  // telestrator yellow, its reference angle ghosted 34 degrees behind it, and the
  // joint they pivot on. The limb-over-joint gap is what makes it read as "!".
  mark: { width: 34, height: 34, backgroundColor: colors.ink, borderRadius: 10, overflow: 'hidden' },
  // Every number below is the icon's own geometry x 34/1024, so the two marks stay
  // the same drawing. The ghost's translate/rotate/translate pivots it on the joint
  // rather than on its own centre, which is where the 34-degree error is measured.
  limb: { position: 'absolute', left: 13.7, top: 8, width: 4, height: 12.8, borderRadius: 2, backgroundColor: colors.telestrator },
  ghostLimb: { position: 'absolute', left: 13.7, top: 11.1, width: 4, height: 12.8, borderRadius: 2, backgroundColor: colors.onInk, opacity: 0.28, transform: [{ translateY: 6.45 }, { rotate: '34deg' }, { translateY: -6.45 }] },
  joint: { position: 'absolute', left: 13.7, top: 21.9, width: 4, height: 4, borderRadius: 2, backgroundColor: colors.telestrator },
  wordmark: { ...type.headline, fontSize: 19, letterSpacing: -0.7 },
  brandSuffix: { fontWeight: '400', color: colors.slate },
  tabs: { flexDirection: 'row', gap: 2 },
  tab: { minHeight: layout.minTouchTarget, justifyContent: 'center', paddingHorizontal: 13, borderRadius: radii.button },
  activeTab: { backgroundColor: colors.accentSoft },
  tabText: { ...type.label, fontSize: 14 },
  activeText: { color: colors.accent },
  pressed: { opacity: 0.65 },
});
