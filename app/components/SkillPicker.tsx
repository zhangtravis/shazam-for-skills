import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { listSkills } from '../lib/api';
import { colors, layout, radii, spacing, type } from '../theme';

/** The record screen's default: the app decides from the clip itself
 * (app/lib/skillDetection.ts). Offered first, and never fetched from the
 * server - it is a mode, not a skill. */
export const AUTO_OPTION = 'auto';

export default function SkillPicker({ value, onChange }: { value: string; onChange: (skill: string) => void }) {
  const [skills, setSkills] = useState<string[]>([value]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    listSkills().then((list) => {
      if (!cancelled && list.length) setSkills(list);
    }).catch((err) => {
      console.error('[SkillPicker] listSkills failed:', err);
      if (!cancelled) setError(true);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [retry]);

  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`Choose skill: ${skillLabel(value)}`} accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.trigger, pressed && { opacity: 0.7 }]} onPress={() => setOpen(true)}>
        <View style={styles.skillDot} />
        <Text style={styles.triggerText}>{skillLabel(value)}</Text>
        <Text style={styles.chevron}>⌄</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Dismiss skill picker" onPress={() => setOpen(false)} />
          <View style={styles.sheet} accessibilityViewIsModal>
            <View style={styles.sheetHeader}>
              <Text style={[type.headline, styles.sheetTitle]}>What are you practicing?</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close skill picker" style={styles.close} onPress={() => setOpen(false)}><Text style={type.headline}>×</Text></Pressable>
            </View>
            <Text style={styles.subtitle}>Leave it on "Detect my sport" and we'll work it out from your clip.</Text>
            {loading && <ActivityIndicator color={colors.accent} accessibilityLabel="Loading skills" />}
            {error && <View style={styles.error}><Text style={styles.errorText}>Couldn't load skills.</Text><Pressable accessibilityRole="button" style={styles.close} onPress={() => setRetry((n) => n + 1)}><Text style={styles.retry}>Retry</Text></Pressable></View>}
            <ScrollView>
              {[AUTO_OPTION, ...skills.filter((skill) => skill !== AUTO_OPTION)].map((skill) => (
                <Pressable key={skill} accessibilityRole="button" accessibilityState={{ selected: skill === value }}
                  style={[styles.option, skill === value && styles.optionActive]} onPress={() => { onChange(skill); setOpen(false); }}>
                  <Text style={[styles.optionText, skill === value && styles.optionTextActive]}>{skillLabel(skill)}</Text>
                  {skill === value && <Text style={styles.optionTextActive}>✓</Text>}
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

export function skillLabel(skillId: string): string {
  if (skillId === AUTO_OPTION) return 'Detect my sport';
  return skillId.replace(/([a-z])([A-Z])/g, '$1 $2').split('-').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.panel, borderRadius: radii.button, borderWidth: 1, borderColor: colors.line, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, minHeight: layout.buttonHeight, alignSelf: 'flex-start', maxWidth: '100%' },
  triggerText: { ...type.label, color: colors.chalk, fontSize: 15, flexShrink: 1 },
  skillDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  chevron: { color: colors.slate, fontSize: 19 },
  backdrop: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'center', padding: layout.screenGutter },
  sheet: { width: '100%', maxWidth: 480, maxHeight: '80%', alignSelf: 'center', backgroundColor: colors.panel, borderRadius: radii.card, padding: spacing.xl, gap: spacing.md },
  sheetTitle: { flex: 1, flexShrink: 1 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  close: { minWidth: layout.minTouchTarget, minHeight: layout.minTouchTarget, justifyContent: 'center', alignItems: 'center' },
  subtitle: { ...type.body, fontSize: 14, color: colors.slate, marginBottom: spacing.sm },
  option: { padding: spacing.lg, minHeight: layout.buttonHeight, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderRadius: radii.button, marginBottom: spacing.xs, gap: spacing.sm },
  optionActive: { backgroundColor: colors.accentSoft },
  optionText: { ...type.body, flexShrink: 1 },
  optionTextActive: { color: colors.accent, fontWeight: '600' },
  error: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  errorText: { ...type.body, color: colors.flag },
  retry: { ...type.label, color: colors.accent },
});
