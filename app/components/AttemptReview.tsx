import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { getSkillContent, type AttemptView, type SkillContent } from '../lib/api';
import { colors, layout, radii, spacing, type } from '../theme';
import AttemptComparisonCard from './AttemptComparisonCard';

// History contains multiple skills. The modal owns its content so reviewing
// a golf attempt never changes the selected skill or a current basketball run.
export default function AttemptReview({ attempt, initialContent, previous = null, onRecordNext }: { attempt: AttemptView; initialContent: SkillContent | null; previous?: AttemptView | null; onRecordNext?: () => void }) {
  const matchingContent = initialContent?.id === attempt.skill ? initialContent : null;
  const [content, setContent] = useState<SkillContent | null>(matchingContent);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setContent(matchingContent);
    setError(false);
    if (matchingContent) return;
    getSkillContent(attempt.skill).then((result) => {
      if (!cancelled) setContent(result);
    }).catch((err) => {
      console.error('[AttemptReview] could not load skill content:', err);
      if (!cancelled) setError(true);
    });
    return () => { cancelled = true; };
  }, [attempt.skill, matchingContent, retry]);

  if (error) return <View accessibilityRole="alert" style={styles.panel}><Text style={styles.error}>Couldn't load this attempt’s coaching content.</Text><Pressable accessibilityRole="button" style={styles.retry} onPress={() => setRetry((value) => value + 1)}><Text style={styles.retryText}>Retry review</Text></Pressable></View>;
  if (!content || content.id !== attempt.skill) return <View style={styles.panel}><ActivityIndicator color={colors.accent} /><Text style={type.body}>Loading attempt review…</Text></View>;
  return <AttemptComparisonCard attempt={attempt} skillContent={content} size="compact" previous={previous} onRecordNext={onRecordNext} />;
}

const styles = StyleSheet.create({
  panel: { backgroundColor: colors.panel, borderRadius: radii.card, padding: spacing.xl, gap: spacing.lg, alignItems: 'center' },
  error: { ...type.body, color: colors.flag },
  retry: { minHeight: layout.minTouchTarget, paddingHorizontal: spacing.lg, borderRadius: radii.button, backgroundColor: colors.accentSoft, justifyContent: 'center' },
  retryText: { ...type.label, color: colors.accent },
});
