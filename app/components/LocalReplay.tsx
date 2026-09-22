import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { readReplay } from '../lib/replayStore';
import { colors, layout, type } from '../theme';

/** Motion is optional; measured pose overlays stay on their exact still frames. */
export default function LocalReplay({ attemptId }: { attemptId: string }) {
  const replay = useMemo(() => readReplay(attemptId), [attemptId]);
  const [open, setOpen] = useState(false);
  if (!replay) return null;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)} style={styles.button}>
      <Text style={styles.label}>{open ? 'Close replay' : 'Replay clip'}</Text>
    </Pressable>
    {open && <Clip uri={replay.videoUri} />}
  </View>;
}
function Clip({ uri }: { uri: string }) {
  const [failed, setFailed] = useState(false);
  const player = useVideoPlayer(uri, video => { video.muted = true; video.play(); });
  useEffect(() => {
    const subscription = player.addListener('statusChange', event => {
      if (event.status === 'error') {
        console.warn('[LocalReplay] local video could not play', event.error);
        setFailed(true);
      }
    });
    return () => subscription.remove();
  }, [player]);
  return failed ? <Text style={type.body}>Replay unavailable. You can still compare the phase images.</Text>
    : <VideoView player={player} nativeControls contentFit="contain" style={styles.video} />;
}
const styles = StyleSheet.create({
  button: { minHeight: layout.minTouchTarget, justifyContent: 'center', alignSelf: 'flex-start' },
  label: { ...type.label, color: colors.accent },
  video: { width: '100%', height: 360, backgroundColor: colors.ink, borderRadius: 12 },
});
