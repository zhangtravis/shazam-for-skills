import { StyleSheet, Text, View } from 'react-native';
import type { MetricDiff, PhaseFeedback, SkillContent } from '../lib/api';
import { spacing, type } from '../theme';
import MetricRow from './MetricRow';
import { skillLabel } from './SkillPicker';

export default function SelectedPhaseDetails({ phase, feedback, diffs, skillContent, measured }: {
  phase: string; feedback?: PhaseFeedback; diffs?: Array<{ name: string; diff: MetricDiff }>;
  skillContent: SkillContent | null; measured: boolean;
}) {
  const lines = feedback?.severity === 'good'
    ? [['Keep doing', feedback.keepDoing], ['Work on next', feedback.workOnNext]]
    : [['What happened', feedback?.observation ?? feedback?.feedback], ['Why it matters', feedback?.whyItMatters], ['What to try', feedback?.correction]];
  return <View style={styles.details}>
    <Text style={type.headline}>{skillLabel(phase)}</Text>
    {!measured ? <Text style={type.body}>Not measured for this skill yet</Text> : <>
      {lines.filter(([, text]) => text).map(([label, text]) => <View key={label} style={styles.beat}><Text style={type.label}>{label}</Text><Text style={type.body}>{text}</Text></View>)}
      {diffs?.map(({ name, diff }) => <MetricRow key={name} name={name} diff={diff} metrics={skillContent?.metrics ?? []} />)}
    </>}
  </View>;
}
const styles = StyleSheet.create({ details: { gap: spacing.lg }, beat: { gap: spacing.xs } });
