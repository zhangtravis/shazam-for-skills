import { StyleSheet, Text, View } from 'react-native';
import type { DrillContent } from '../lib/api';
import { colors, layout, radii, spacing, type } from '../theme';

// `order` (1-based, "DRILL 01" - coaches say "first drill") is derived from
// array position where this is rendered, not part of the drill data itself.
export default function DrillCard({ drill, order }: { drill: DrillContent; order: number }) {
  return (
    <View style={styles.card}>
      <Text style={type.label}>DRILL {String(order).padStart(2, '0')}</Text>
      <Text style={styles.name}>{drill.name}</Text>
      <Text style={styles.why}>{drill.why}</Text>
      <Text style={styles.how}>{drill.how}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.panel, borderRadius: radii.card, padding: layout.cardPadding, gap: spacing.xs },
  name: { ...type.headline, color: colors.chalk },
  why: { ...type.body, color: colors.slate },
  how: { ...type.body, color: colors.chalk },
});
