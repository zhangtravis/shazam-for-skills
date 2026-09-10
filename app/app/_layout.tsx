import { Stack, useGlobalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import CalloutRenderer from '../components/CalloutRenderer';
import { colors } from '../theme';

export default function RootLayout() {
  // GLOBAL, not local: useLocalSearchParams resolves against the CALLING
  // segment, so a root layout does not see a child screen's params and this
  // would be permanently undefined - the live watcher would never fire and
  // every callout would silently fall through to the next-launch resume.
  const { justSubmittedAttemptId } = useGlobalSearchParams<{ justSubmittedAttemptId?: string }>();

  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.panel },
          headerTintColor: colors.chalk,
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.court },
          headerBackTitle: 'Back',
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="session" options={{ title: 'Film Session' }} />
      </Stack>
      {/* Renders nothing. Mounted here rather than in session.tsx so the
          flaw-callout pass survives the user navigating away mid-coaching -
          see the component's own doc comment. */}
      <CalloutRenderer attemptId={justSubmittedAttemptId ?? null} />
      {/* "dark" = dark icons/text, correct for the app's light theme (see
          theme.ts) - was "light" from before that pivot, invisible on a
          light background. The camera screen sits under this same global
          setting; not split per-screen for now since it isn't blocking
          anything - a real follow-up if it reads poorly over the live
          viewfinder in practice. */}
      <StatusBar style="dark" />
    </>
  );
}
