// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordScreen from '../app/index';
import SessionScreen from '../app/session';
import { appUpdateRequiredError } from '../lib/appUpdateRequired';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), dismissTo: vi.fn(), blur: () => {}, permission: { granted: false, status: 'denied' }, requestCamera: vi.fn(),
  requestLibrary: vi.fn(), pick: vi.fn(), listSkills: vi.fn(), getSkillContent: vi.fn(), listAttempts: vi.fn(),
  cleanUrls: vi.fn(), record: vi.fn(), stopRecording: vi.fn(),
  analyze: vi.fn(), getReferenceBand: vi.fn(), createAttempt: vi.fn(), submitExtraction: vi.fn(), stills: vi.fn(), upload: vi.fn(),
  savePendingStills: vi.fn(), renderPhaseOverlays: vi.fn(),
  extract: vi.fn(), analyzeExtraction: vi.fn(), decideSkill: vi.fn(),
}));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return { ...native, AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(true), addEventListener: () => ({ remove() {} }) }, Modal: (props: import('react-native').ModalProps) => <native.Modal {...props} animationType="none" /> };
});
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return { Stack: { Screen: () => null }, router: { push: mocks.push, dismissTo: mocks.dismissTo }, useLocalSearchParams: () => ({}), useFocusEffect: (callback: () => () => void) => useEffect(() => { mocks.blur = callback(); return mocks.blur; }, [callback]) };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => <div data-testid="status-bar" data-style={style} /> }));
vi.mock('expo-camera', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    CameraView: forwardRef(({ facing }: { facing: string }, ref) => {
      useImperativeHandle(ref, () => ({ recordAsync: mocks.record, stopRecording: mocks.stopRecording }));
      return <div data-testid="camera-feed" data-facing={facing}>Camera feed</div>;
    }),
    useCameraPermissions: () => [mocks.permission, mocks.requestCamera],
  };
});
vi.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: mocks.requestLibrary, launchImageLibraryAsync: mocks.pick, VideoExportPreset: { H264_1280x720: 1 } }));
vi.mock('expo-video', () => ({ useVideoPlayer: () => ({}), VideoView: ({ contentFit }: { contentFit: string }) => <div data-fit={contentFit}>Video preview</div> }));
vi.mock('../lib/skillPreference', () => ({ readStoredSkill: () => null, resolveInitialSkill: () => 'basketball-free-throw', browsingSkill: () => 'basketball-free-throw', storeSkill: vi.fn() }));
vi.mock('../lib/replayStore', () => ({ saveReplay: vi.fn() }));
vi.mock('../lib/localVideoStorage', () => ({ persistRecordingLocally: (uri: string) => uri }));
vi.mock('../lib/onDeviceExtraction', () => ({ analyzeOnDevice: mocks.analyze, extractOnDevice: mocks.extract, analyzeExtraction: mocks.analyzeExtraction, extractPhaseStills: mocks.stills }));
// Detection is exercised on its own (lib/skillDetection.test.ts); these
// screen tests only care that a decided skill flows through the capture flow.
vi.mock('../lib/skillDetection', () => ({ AUTO_SKILL: 'auto', decideSkill: mocks.decideSkill }));
vi.mock('../lib/upload', () => ({ uploadFile: mocks.upload }));
vi.mock('../lib/overlayRender', () => ({ renderPhaseOverlays: mocks.renderPhaseOverlays }));
// `resolvePass1Inputs` is pure and unit-tested in lib/pendingStills.test.ts. Here it
// stands in as "use the pre-move paths", which is exactly what it returns when
// savePendingStills persisted nothing - the case beforeEach sets up below.
vi.mock('../lib/pendingStills', () => ({
  savePendingStills: mocks.savePendingStills,
  resolvePass1Inputs: (_phases: string[], _saved: unknown, fallback: unknown) => fallback,
}));
vi.mock('../lib/useAttemptPolling', () => ({ useAttemptPolling: () => ({ attempt: null }) }));
vi.mock('../lib/api', () => ({ getStillUploadUrls: mocks.cleanUrls, listSkills: mocks.listSkills, getSkillContent: mocks.getSkillContent, listAttempts: mocks.listAttempts, getReferenceBand: mocks.getReferenceBand, createAttempt: mocks.createAttempt, submitOnDeviceExtraction: mocks.submitExtraction }));
vi.mock('expo-image', () => ({ Image: () => <div>Phase frame</div> }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permission = { granted: false, status: 'denied' };
  mocks.record.mockResolvedValue({ uri: 'file:///recording.mov' });
  mocks.listSkills.mockResolvedValue(['basketball-free-throw', 'golf-iron-swing']);
  mocks.listAttempts.mockResolvedValue([]);
  mocks.getSkillContent.mockResolvedValue({ id: 'basketball-free-throw', laterality: {}, definition: {}, metrics: [], phaseOrder: [], drillCatalog: [] });
  mocks.requestLibrary.mockResolvedValue({ granted: true });
  mocks.pick.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///attempt.mov', duration: 5000 }] });
  mocks.getReferenceBand.mockResolvedValue({ metrics: {} });
  // `frames` has to hold a real entry at the phase's frame index: the screen reads
  // `frames[analysis.phases[phase]].image` to build the overlay plan's landmarks.
  mocks.extract.mockResolvedValue([{ image: { nose: { x: 0.5, y: 0.2, visibility: 1 } } }]);
  mocks.decideSkill.mockResolvedValue({ skill: 'basketball-free-throw' });
  mocks.analyzeExtraction.mockReturnValue({ valid: true, validity: { valid: true }, phases: { setup: 0 }, fps: 30, side: 'right' });
  mocks.createAttempt.mockResolvedValue({ attemptId: 'new-attempt' });
  mocks.submitExtraction.mockResolvedValue({ extractionId: 'new-extraction', stillUploadUrls: { setup: 'https://upload.example/frame' } });
  mocks.cleanUrls.mockResolvedValue({ stillUploadUrls: {} });
  mocks.stills.mockResolvedValue({ setup: 'file:///frame.jpg' });
  // null = persisted nothing, so pass 1 renders from the pre-move temp paths.
  mocks.savePendingStills.mockReturnValue(null);
  mocks.renderPhaseOverlays.mockResolvedValue({ setup: 'file:///new-attempt_setup.jpg' });
  mocks.upload.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('capture flow', () => {
  it('keeps light status text through capture and review, and releases it on blur', async () => {
    render(<RecordScreen />);
    expect(screen.getByTestId('status-bar').getAttribute('data-style')).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    await screen.findByText('Video preview');
    expect(screen.getByTestId('status-bar').getAttribute('data-style')).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    expect(screen.getByTestId('status-bar').getAttribute('data-style')).toBe('light');
    act(() => mocks.blur());
    expect(screen.queryByTestId('status-bar')).toBeNull();
  });
  it('opens with an edge-to-edge camera surface and no studio introduction', async () => {
    render(<RecordScreen />);
    expect(getComputedStyle(screen.getByTestId('camera-background')).position).toBe('absolute');
    expect(screen.queryByText('Your next attempt.')).toBeNull();
    expect(screen.queryByText('A good clip makes a great starting point.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Framing tips' }));
    expect(await screen.findByText('A good clip makes a great starting point.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByText('A good clip makes a great starting point.')).toBeNull());
  });
  it('opens sessions from the camera toolbar with the selected skill', () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    expect(mocks.push).toHaveBeenCalledWith({ pathname: '/session', params: { skill: 'basketball-free-throw' } });
  });

  it('switches from the back camera to the front and back again', async () => {
    mocks.permission = { granted: true, status: 'granted' };
    render(<RecordScreen />);
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('back');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to front camera' }));
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('front');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to back camera' }));
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('back');
    expect(await screen.findByText('Keep your movement in frame')).toBeTruthy();
  });
  it('disables camera switching without camera permission', () => {
    render(<RecordScreen />);
    const flip = screen.getByRole('button', { name: 'Switch to front camera' });
    expect(flip.hasAttribute('disabled')).toBe(true);
    fireEvent.click(flip);
    expect(screen.queryByTestId('camera-feed')).toBeNull();
  });
  it('prevents switching during a recording and preserves the choice on retake', async () => {
    mocks.permission = { granted: true, status: 'granted' };
    let finishRecording!: (result: { uri: string }) => void;
    mocks.record.mockImplementationOnce(() => new Promise((resolve) => { finishRecording = resolve; }));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch to front camera' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    const flip = screen.getByRole('button', { name: 'Switch to back camera' });
    expect(flip.hasAttribute('disabled')).toBe(true);
    fireEvent.click(flip);
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('front');
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(mocks.stopRecording).toHaveBeenCalledOnce();
    await act(async () => finishRecording({ uri: 'file:///recording.mov' }));
    expect(screen.queryByText('Flip camera')).toBeNull();
    expect(screen.getByTestId('camera-screen').contains(screen.getByText('Video preview'))).toBe(true);
    expect(screen.queryByText('A new perspective.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('front');
    expect(screen.getByRole('button', { name: 'Switch to back camera' }).hasAttribute('disabled')).toBe(false);
  });
  it('allows switching again after recording fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.permission = { granted: true, status: 'granted' };
    mocks.record.mockRejectedValueOnce(new Error('camera unavailable'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Switch to front camera' }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to front camera' }));
    expect(screen.getByTestId('camera-feed').getAttribute('data-facing')).toBe('front');
    log.mockRestore();
  });
  it('releases the camera when the Record screen loses focus', async () => {
    mocks.permission = { granted: true, status: 'granted' };
    render(<RecordScreen />);
    expect(screen.getByText('Camera feed')).toBeTruthy();
    act(() => mocks.blur());
    await waitFor(() => expect(screen.queryByText('Camera feed')).toBeNull());
  });
  it('keeps Library available when camera permission is denied', async () => {
    render(<RecordScreen />);
    expect(screen.getByRole('button', { name: 'Start recording' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(await screen.findByText('Video preview')).toBeTruthy();
    expect(screen.getByTestId('camera-background').contains(screen.getByText('Video preview'))).toBe(true);
    expect(screen.getByText('Video preview').getAttribute('data-fit')).toBe('contain');
    expect(screen.queryByText('A new perspective.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Upload & process' })).toBeTruthy();
  });
  it('retakes a library clip using the existing camera stage', async () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retake' }));
    expect(screen.queryByText('Video preview')).toBeNull();
    expect(screen.getByTestId('camera-screen')).toBeTruthy();
  });
  it('handles a canceled library selection without entering preview', async () => {
    mocks.pick.mockResolvedValue({ canceled: true });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    await waitFor(() => expect(mocks.pick).toHaveBeenCalledOnce());
    expect(screen.queryByText('Video preview')).toBeNull();
  });
  it('rejects clips beyond the existing 20-second limit', async () => {
    mocks.pick.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///long.mov', duration: 21000 }] });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Video preview')).toBeNull();
  });
  it('uploads clean originals before rendering annotated stills', async () => {
    mocks.cleanUrls.mockResolvedValue({ cleanStillUploadUrls: { setup: 'https://upload.example/clean' } });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.cleanUrls).toHaveBeenCalledWith('new-attempt', true);
    expect(mocks.upload.mock.calls[0].slice(0, 2)).toEqual(['file:///frame.jpg', 'https://upload.example/clean']);
    expect(mocks.upload.mock.invocationCallOrder[0]).toBeLessThan(mocks.renderPhaseOverlays.mock.invocationCallOrder[0]);
  });
  it('runs the existing extraction, still upload and session navigation sequence', async () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ pathname: '/session', params: { justSubmittedAttemptId: 'new-attempt', skill: 'basketball-free-throw' } }));
    // Extraction first (no skill needed), then the skill, then the measuring.
    expect(mocks.extract).toHaveBeenCalledWith('file:///attempt.mov', expect.any(Function));
    expect(mocks.decideSkill).toHaveBeenCalledWith('file:///attempt.mov', expect.anything(), 'auto');
    expect(mocks.analyzeExtraction).toHaveBeenCalledWith(expect.anything(), { metrics: {} }, {}, {});
    // The phone draws the skeleton itself and uploads a finished PNG (ADR 0018) -
    // clean companions are uploaded separately, and there is no submitAttempt call to
    // kick off a server-side render any more.
    expect(mocks.renderPhaseOverlays).toHaveBeenCalledWith(
      'new-attempt',
      { setup: { stillPath: 'file:///frame.jpg', landmarks: { nose: { x: 0.5, y: 0.2, visibility: 1 } } } },
      'right',
      expect.any(Function),
    );
    expect(mocks.upload).toHaveBeenCalledWith('file:///new-attempt_setup.jpg', 'https://upload.example/frame', 'image/jpeg');
  });
  it('keeps the same media surface through analysis and upload failure, and resumes - not restarts - on retry', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let finishAnalysis!: (value: unknown) => void;
    const extracted = await mocks.extract();
    mocks.extract.mockClear(); // that call above is test setup, not part of the flow under test
    mocks.extract.mockImplementationOnce(() => new Promise((resolve) => { finishAnalysis = resolve; }));
    let failUpload!: (reason: Error) => void;
    mocks.upload.mockImplementationOnce(() => new Promise((_resolve, reject) => { failUpload = reject; }));
    render(<RecordScreen />);
    const surface = screen.getByTestId('camera-background');
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByText('Analyzing your form… 0%')).toBeTruthy();
    await waitFor(() => expect(finishAnalysis).toBeTypeOf('function'));
    expect(screen.getByTestId('camera-background')).toBe(surface);
    expect(surface.contains(screen.getByText('Video preview'))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retake' })).toBeNull();
    // Navigating away mid-analysis is no longer blocked - see the "allows
    // navigating to Sessions while an upload is still in flight" test below
    // for what happens on the other side of that tap.
    expect(screen.getByRole('button', { name: 'Sessions' })).toBeTruthy();
    await act(async () => finishAnalysis(extracted));
    expect(await screen.findByText('Uploading… 0%')).toBeTruthy();
    expect(screen.getByTestId('camera-background')).toBe(surface);
    await act(async () => failUpload(new Error('offline')));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('camera-background')).toBe(surface);
    // The resumed retry: jumps straight back to "Uploading…", never
    // "Analyzing…" again - the slow on-device step is not repeated.
    fireEvent.click(screen.getByRole('button', { name: 'Upload & process' }));
    expect(screen.queryByText(/Analyzing your form/)).toBeNull();
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    // The real point of this test: a network failure after the slow step
    // completed must never cost that work again, and must never mint a
    // second attempt row for the same clip.
    expect(mocks.extract).toHaveBeenCalledTimes(1);
    expect(mocks.createAttempt).toHaveBeenCalledTimes(1);
    expect(mocks.submitExtraction).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
  it('starts clean on a genuinely new clip rather than inheriting the previous one\'s cached attempt', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.upload.mockRejectedValueOnce(new Error('offline'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    // Retake, pick a DIFFERENT clip, and upload it clean - this must not
    // reuse the first clip's cached analysis or attemptId.
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    mocks.pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///second-attempt.mov', duration: 4000 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.extract).toHaveBeenCalledTimes(2);
    expect(mocks.extract).toHaveBeenLastCalledWith('file:///second-attempt.mov', expect.any(Function));
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
  it('keeps uploading after the screen loses focus - navigating to Sessions must not cancel it', async () => {
    let finishAnalysis!: (value: unknown) => void;
    const extracted = await mocks.extract();
    mocks.extract.mockClear();
    mocks.extract.mockImplementationOnce(() => new Promise((resolve) => { finishAnalysis = resolve; }));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(finishAnalysis).toBeTypeOf('function'));

    // Tap to Sessions, then simulate the navigation actually taking this
    // screen out of focus - uploadAndProcess is not cancelled by blur (see
    // useFocusEffect's cleanup, which only touches recording state), and
    // Stack keeps this screen mounted rather than unmounting it, so nothing
    // here should stop the in-flight attempt from finishing.
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    expect(mocks.push).toHaveBeenCalledWith({ pathname: '/session', params: { skill: 'basketball-free-throw' } });
    act(() => mocks.blur());

    await act(async () => finishAnalysis(extracted));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/session', params: expect.objectContaining({ justSubmittedAttemptId: 'new-attempt' }) }),
    ));
    expect(mocks.upload).toHaveBeenCalled();
  });
  // The analyzing bar used to loop a sliding chunk forever. It is now one
  // determinate bar filled by the native extractor's own progress events.
  it('fills a single analyzing bar from extraction progress instead of looping', async () => {
    let reportProgress!: (fraction: number) => void;
    let finishAnalysis!: (value: unknown) => void;
    const extracted = await mocks.extract();
    mocks.extract.mockImplementationOnce((_uri, onProgress) => {
      reportProgress = onProgress;
      return new Promise((resolve) => { finishAnalysis = resolve; });
    });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(reportProgress).toBeTypeOf('function'));

    const bars = screen.getAllByRole('progressbar');
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute('aria-label')).toBe('Analyzing your form');
    expect(screen.getByTestId('processing-progress-fill').style.width).toBe('0%');

    await act(async () => reportProgress(0.42));
    expect(screen.getByText('Analyzing your form… 42%')).toBeTruthy();
    expect(screen.getByTestId('processing-progress-fill').style.width).toBe('42%');

    // The same single bar carries on into upload, starting from its own 0.
    await act(async () => finishAnalysis(extracted));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
  });
  it('starts a second attempt\'s analyzing bar empty, not where the first one ended', async () => {
    const progressCallbacks: Array<(fraction: number) => void> = [];
    const extracted = await mocks.extract();
    mocks.extract.mockImplementation(async (_uri, onProgress) => {
      progressCallbacks.push(onProgress);
      onProgress(1);
      return extracted;
    });
    mocks.analyzeExtraction.mockReturnValueOnce({ valid: false, validity: { valid: false, message: 'No shot found' } });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByRole('alert')).toBeTruthy();

    // A genuinely new clip: the same one would resume from its cached
    // frames (that is the point of the checkpoint) and never show the
    // analyzing bar again.
    let finishAnalysis!: (value: unknown) => void;
    mocks.extract.mockImplementationOnce(() => new Promise((resolve) => { finishAnalysis = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    mocks.pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///second-attempt.mov', duration: 4000 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByText('Analyzing your form… 0%')).toBeTruthy();
    expect(progressCallbacks).toHaveLength(1);
    await act(async () => finishAnalysis(extracted));
  });
  // Nothing is analysed as a skill nobody chose: when detection cannot
  // decide (a tennis clip, an unfamiliar movement, no network), the screen
  // asks - and answering resumes from the frames already extracted rather
  // than starting the slow step again.
  it('asks which skill it is when detection cannot decide, then resumes without re-extracting', async () => {
    mocks.decideSkill.mockResolvedValueOnce({ choices: ['tennis-forehand', 'tennis-backhand-one-handed'] });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));

    expect(await screen.findByText('Which one was that?')).toBeTruthy();
    expect(mocks.createAttempt).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Tennis Backhand One Handed' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.createAttempt).toHaveBeenCalledWith('tennis-backhand-one-handed', 'mov');
    expect(mocks.extract).toHaveBeenCalledTimes(1);
    // Asked once for this clip, not again on the way through.
    expect(mocks.decideSkill).toHaveBeenCalledTimes(1);
  });

  it('returns to preview with an error when analysis fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.extract.mockRejectedValueOnce(new Error('native extraction failed'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('camera-screen').contains(screen.getByRole('alert'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Retake' })).toBeTruthy();
    expect(mocks.push).not.toHaveBeenCalled();
    log.mockRestore();
  });

  // "Check your connection and try again" would send someone on a build older
  // than the skill retrying forever.
  it('tells the user to update the app when this build cannot analyze the skill', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Thrown by `analyzeExtraction`, not by extraction: the skill is not
    // known until detection has run, so the compatibility check moved to the
    // measuring half (see assertSkillSupported in lib/onDeviceExtraction.ts).
    mocks.analyzeExtraction.mockImplementationOnce(() => {
      throw appUpdateRequiredError(['frameSignals["contact"].fn "wristHeightAboveHipsTorso"']);
    });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Update the app/);
    expect(mocks.push).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('session history', () => {
  it('offers a working recording action for an empty history', async () => {
    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record an attempt' }));
    expect(mocks.dismissTo).toHaveBeenCalledWith('/');
  });
  it('filters history by the current skill', async () => {
    render(<SessionScreen />);
    await screen.findByRole('button', { name: 'Record an attempt' });
    mocks.listAttempts.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'This skill' }));
    await waitFor(() => expect(mocks.listAttempts).toHaveBeenCalledWith('basketball-free-throw'));
    expect(mocks.listAttempts).not.toHaveBeenCalledWith('golf-iron-swing');
  });
  it('does not refetch a filter it already has cached', async () => {
    render(<SessionScreen />);
    await screen.findByRole('button', { name: 'Record an attempt' });
    fireEvent.click(screen.getByRole('button', { name: 'This skill' }));
    await waitFor(() => expect(mocks.listAttempts).toHaveBeenCalledWith('basketball-free-throw'));

    mocks.listAttempts.mockClear();
    mocks.listSkills.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    fireEvent.click(screen.getByRole('button', { name: 'This skill' }));
    await screen.findByRole('button', { name: 'Record an attempt' });
    expect(mocks.listAttempts).not.toHaveBeenCalled();
    expect(mocks.listSkills).not.toHaveBeenCalled();
  });
  it('distinguishes a failed load from an empty history and retries', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listAttempts.mockRejectedValueOnce(new Error('offline'));
    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry history' }));
    expect(await screen.findByRole('button', { name: 'Record an attempt' })).toBeTruthy();
    log.mockRestore();
  });
});
