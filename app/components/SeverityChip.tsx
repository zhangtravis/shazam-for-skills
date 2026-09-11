import { StyleSheet, Text, View } from 'react-native';
import { severityStyle, type Severity } from '../lib/severityStyle';
import { radii, spacing, type } from '../theme';

export default function SeverityChip({ severity }: { severity: Severity }) {
  const style = severityStyle(severity);
  return (
    <View style={[styles.chip, { backgroundColor: style.background }]}>
      <Text style={[styles.text, { color: style.color }]}>{style.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { alignSelf: 'flex-start', borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  text: { ...type.label, fontSize: 11, letterSpacing: 0.4, textTransform: 'uppercase' },
});
