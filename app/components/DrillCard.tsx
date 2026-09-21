import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useState } from 'react';
import type { DrillContent } from '../lib/api';
import { colors, layout, radii, spacing, type } from '../theme';

// No per-card "Practice drill N" label: the section it lives in
// (AttemptComparisonCard's "Suggested drills") already says what this list
// is, and repeating that on every card was clutter, not clarity - the
// drill's own name is the headline here.
export default function DrillCard({ drill }: { drill: DrillContent }) {
  const [howOpen, setHowOpen] = useState(false);
  return (
    <View style={styles.card}>
      <Text style={styles.name}>{drill.name}</Text>
      <Text style={styles.why}>{drill.why}</Text>
      <Pressable
        accessibilityRole="button" aria-expanded={howOpen}
        onPress={() => setHowOpen((open) => !open)} style={styles.howButton}
      >
        <Text style={styles.howButtonText}>{howOpen ? 'Hide' : 'How'}</Text>
      </Pressable>
      {howOpen && <Text style={styles.how}>{drill.how}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.court, borderRadius: radii.card, padding: layout.cardPadding, gap: spacing.sm },
  name: { ...type.headline, color: colors.chalk },
  why: { ...type.body, color: colors.slate },
  howButton: { alignSelf: 'flex-start', minHeight: layout.minTouchTarget, justifyContent: 'center' },
  howButtonText: { ...type.label, color: colors.accent },
  how: { ...type.body, color: colors.chalk },
});
