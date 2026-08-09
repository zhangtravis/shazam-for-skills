import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { listSkills } from '../lib/api';
import { colors, layout, radii, spacing, type } from '../theme';

/** Simple dropdown backed by GET /v1/skills - only one skill exists today
 * (basketball-free-throw), but this never hardcodes that: the list comes
 * from the API, so a second skill just appears here once one has data. */
export default function SkillPicker({ value, onChange }: { value: string; onChange: (skill: string) => void }) {
  const [skills, setSkills] = useState<string[]>([value]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    listSkills()
      .then((list) => list.length > 0 && setSkills(list))
      .catch((err) => console.error('[SkillPicker] listSkills failed:', err));
  }, []);

  return (
    <>
      <Pressable style={styles.trigger} onPress={() => setOpen(true)}>
        <Text style={styles.triggerText}>{skillLabel(value)}</Text>
        <Text style={styles.chevron}>▾</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <View style={styles.sheet}>
            {skills.map((skill) => (
              <Pressable
                key={skill}
                style={styles.option}
                onPress={() => {
                  onChange(skill);
                  setOpen(false);
                }}
              >
                <Text style={[styles.optionText, skill === value && styles.optionTextActive]}>{skillLabel(skill)}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

function skillLabel(skillId: string): string {
  return skillId
    .split('-')
    .map((w) => w[0]?.toUpperCase() + w.slice(1))
    .join(' ');
}

const styles = StyleSheet.create({
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: colors.panel,
    borderRadius: radii.chip,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    alignSelf: 'flex-start',
  },
  triggerText: { ...type.headline, fontSize: 16, color: colors.chalk },
  chevron: { color: colors.slate },
  backdrop: { flex: 1, backgroundColor: colors.scrim, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.panel, borderRadius: radii.card, margin: layout.screenGutter, padding: spacing.sm },
  option: { paddingVertical: spacing.md, paddingHorizontal: spacing.md, minHeight: layout.minTouchTarget, justifyContent: 'center' },
  optionText: { ...type.body, color: colors.chalk },
  // Bold chalk, not telestrator text - this one wasn't a token-reuse bug
  // like the others (it was already telestrator-on-dark-panel before, and
  // that had fine contrast), but yellow text directly on a now-white panel
  // doesn't, so it gets the same fix: dark, not accent-colored, text.
  optionTextActive: { color: colors.chalk, fontWeight: '700' },
});
