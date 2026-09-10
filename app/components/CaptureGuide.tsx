import { StyleSheet, Text, View } from 'react-native';
import { MAX_ATTEMPT_DURATION_SECONDS } from '../lib/clipDuration';
import { colors, spacing, type } from '../theme';

export default function CaptureGuide() {
  return (
    <View style={styles.guide}>
      <Text style={styles.title}>A good clip makes a great starting point.</Text>
      <View style={styles.tip}><Text style={styles.number}>1</Text><Text style={styles.copy}>Keep the relevant body parts in frame — whether that’s your hands or your whole body.</Text></View>
      <View style={styles.tip}><Text style={styles.number}>2</Text><Text style={styles.copy}>Set your phone down somewhere steady.</Text></View>
      <View style={styles.tip}><Text style={styles.number}>3</Text><Text style={styles.copy}>Capture one full attempt, up to {MAX_ATTEMPT_DURATION_SECONDS} seconds.</Text></View>
    </View>
  );
}

const styles = StyleSheet.create({
  guide: { gap: spacing.lg, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: spacing.xl },
  title: { ...type.label, color: colors.chalk, fontSize: 14 },
  tip: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  number: { ...type.label, width: 24, lineHeight: 24, textAlign: 'center', borderRadius: 12, backgroundColor: colors.panel, color: colors.accent },
  copy: { ...type.body, fontSize: 14, lineHeight: 23, color: colors.slate, flex: 1 },
});
