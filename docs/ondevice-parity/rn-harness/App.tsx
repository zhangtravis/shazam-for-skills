import { Asset } from 'expo-asset';
// SDK 54's default `expo-file-system` export replaced the string-based API
// this harness wants (writeAsStringAsync/documentDirectory) with a new
// File/Directory-object API - the old surface throws at runtime now instead
// of just deprecation-warning. `expo-file-system/legacy` restores it.
import * as FileSystem from 'expo-file-system/legacy';
import { useEffect, useState } from 'react';
import { Button, ScrollView, StyleSheet, Text, View } from 'react-native';
import PoseParityModule from './modules/pose-parity-module/src/PoseParityModule';

// RN/Expo bridge side of the on-device parity experiment - see
// /ondevice-parity-findings.md at the repo root. Deliberately as close to
// docs/ondevice-parity/swift-harness/'s own App.swift as the two platforms
// allow: same 8 clips, same fps values, same "run on launch, write JSON to
// Documents, let a human pull the files" shape - the point is isolating
// whatever the RN bridge itself contributes, not building a different test.
const CLIPS: Array<{ label: string; asset: number; fps: number }> = [
  { label: 'free-throw-right', asset: require('./assets/videos/free-throw-right.mp4'), fps: 24.0 },
  { label: 'free-throw-right2', asset: require('./assets/videos/free-throw-right2.mp4'), fps: 24.0 },
  { label: 'free-throw-right3', asset: require('./assets/videos/free-throw-right3.mp4'), fps: 24.0 },
  { label: 'free-throw-woman-left', asset: require('./assets/videos/free-throw-woman-left.mp4'), fps: 24.0 },
  { label: 'free-throw-woman-left2', asset: require('./assets/videos/free-throw-woman-left2.mp4'), fps: 24.0 },
  { label: 'free-throw-woman-left3', asset: require('./assets/videos/free-throw-woman-left3.mp4'), fps: 24.0 },
  { label: 'free-throw-woman-right', asset: require('./assets/videos/free-throw-woman-right.mp4'), fps: 24.0 },
  { label: 'free-throw-woman-top-right', asset: require('./assets/videos/free-throw-woman-top-right.mp4'), fps: 24.0 },
];
const MODEL_ASSET = require('./assets/model/pose_landmarker_full.task');

export default function App() {
  const [lines, setLines] = useState<string[]>(['Not started.']);

  async function run() {
    setLines([]);
    const append = (line: string) => {
      console.log(`[rn-harness] ${line}`);
      setLines((prev) => [...prev, line]);
    };

    // Asset resolution (require -> a real on-disk file:// URI) is itself
    // part of what this experiment is testing - it's the RN-idiomatic
    // equivalent of a recorded attempt's local file:// URI in the real app
    // (see app/lib/upload.ts), not a shortcut around it.
    const modelAsset = Asset.fromModule(MODEL_ASSET);
    await modelAsset.downloadAsync();
    const modelPath = modelAsset.localUri;
    if (!modelPath) {
      append('ERROR: pose_landmarker_full.task did not resolve to a local file - check metro.config.js\'s assetExts includes "task".');
      return;
    }

    for (const clip of CLIPS) {
      try {
        const videoAsset = Asset.fromModule(clip.asset);
        await videoAsset.downloadAsync();
        const videoPath = videoAsset.localUri;
        if (!videoPath) {
          append(`SKIP ${clip.label}: asset did not resolve to a local file.`);
          continue;
        }

        const t0 = Date.now();
        const json = await PoseParityModule.extract(videoPath, modelPath, clip.fps);
        const elapsed = (Date.now() - t0) / 1000;

        const parsed = JSON.parse(json) as { frameCount: number; results: Array<{ detected: boolean }> };
        const detected = parsed.results.filter((r) => r.detected).length;

        const outPath = `${FileSystem.documentDirectory}${clip.label}.rn.landmarks.json`;
        await FileSystem.writeAsStringAsync(outPath, json);
        append(`OK ${clip.label}: ${detected}/${parsed.frameCount} detected, ${elapsed.toFixed(1)}s -> ${clip.label}.rn.landmarks.json`);
      } catch (err) {
        append(`ERROR ${clip.label}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    append('Done. Pull *.rn.landmarks.json from the Documents directory (Xcode: Window > Devices and Simulators > Download Container).');
  }

  // Auto-runs on launch (in addition to the manual button), same reasoning
  // as the pure-Swift harness's own App.swift - lets this be driven
  // headlessly via `simctl launch` rather than requiring a tap.
  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Pose Parity RN Harness</Text>
      <Text style={styles.subtitle}>
        Runs the SAME extraction (docs/ondevice-parity/swift-harness's PoseExtractionHarness.swift, unchanged) through the
        real Expo Native Module bridge instead of a plain Swift app - isolates what the bridge itself contributes.
      </Text>
      <Button title="Run" onPress={run} />
      <ScrollView style={styles.log}>
        {lines.map((line, i) => (
          <Text key={i} style={styles.logLine}>
            {line}
          </Text>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', paddingTop: 60, paddingHorizontal: 16 },
  title: { fontSize: 20, fontWeight: 'bold', marginBottom: 8 },
  subtitle: { fontSize: 12, color: '#666', marginBottom: 16 },
  log: { flex: 1, marginTop: 12 },
  logLine: { fontFamily: 'Courier', fontSize: 12, marginBottom: 6 },
});
