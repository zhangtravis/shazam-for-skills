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
      <StatusBar style="light" />
    </>
  );
}
