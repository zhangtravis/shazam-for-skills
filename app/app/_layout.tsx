import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { colors } from '../theme';

export default function RootLayout() {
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
