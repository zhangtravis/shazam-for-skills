// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordScreen from '../app/index';
import SessionScreen from '../app/session';
import { appUpdateRequiredError } from '../lib/appUpdateRequired';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), dismissTo: vi.fn(), blur: () => {}, permission: { granted: false, status: 'denied' }, requestCamera: vi.fn(),
  requestLibrary: vi.fn(), pick: vi.fn(), listSkills: vi.fn(), getSkillContent: vi.fn(), listAttempts: vi.fn(),
  preparedMissing: false, prepare: vi.fn(), videoUpload: vi.fn(), submitVideo: vi.fn(), getAttempt: vi.fn(), phaseFrames: vi.fn(), replay: vi.fn(), cleanUrls: vi.fn(), record: vi.fn(), stopRecording: vi.fn(),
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
vi.mock('../lib/replayStore', () => ({ saveReplay: mocks.replay }));
vi.mock('../lib/exportedClips', () => ({ deleteExportedCopy: vi.fn() }));
vi.mock('../lib/localVideoStorage', () => ({ persistRecordingLocally: (uri: string) => uri }));
vi.mock('../lib/onDeviceExtraction', () => ({ analyzeOnDevice: mocks.analyze, extractOnDevice: mocks.extract, analyzeExtraction: mocks.analyzeExtraction, extractPhaseStills: mocks.stills }));
// Detection is exercised on its own (lib/skillDetection.test.ts); these
// screen tests only care that a decided skill flows through the capture flow.
vi.mock('../lib/skillDetection', () => ({ AUTO_SKILL: 'auto', decideSkill: mocks.decideSkill }));
vi.mock('../lib/upload', () => ({ uploadFile: mocks.upload }));
vi.mock('../lib/videoUpload', () => ({
  ensurePreparedUpload: (uri: string, previous: unknown, uploaded: boolean) => {
    if (mocks.preparedMissing && uploaded) throw Object.assign(new Error('missing'), { name: 'MissingUploadedVideo' });
    return previous ?? mocks.prepare(uri);
  },
  uploadAttemptVideo: mocks.videoUpload,
  clipTooLongMessage: () => null,
}));
vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({ default: { extractStills: mocks.stills } }));

vi.mock('../lib/overlayRender', () => ({ renderPhaseOverlays: mocks.renderPhaseOverlays }));
// `resolvePass1Inputs` is pure and unit-tested in lib/pendingStills.test.ts. Here it
// stands in as "use the pre-move paths", which is exactly what it returns when
// savePendingStills persisted nothing - the case beforeEach sets up below.
vi.mock('../lib/pendingStills', () => ({
  savePendingStills: mocks.savePendingStills,
  resolvePass1Inputs: (_phases: string[], _saved: unknown, fallback: unknown) => fallback,
}));
vi.mock('../lib/useAttemptPolling', () => ({ useAttemptPolling: () => ({ attempt: null }) }));
vi.mock('../lib/api', () => ({ getPhaseFrames: mocks.phaseFrames, submitVideo: mocks.submitVideo, getAttempt: mocks.getAttempt, getStillUploadUrls: mocks.cleanUrls, listSkills: mocks.listSkills, getSkillContent: mocks.getSkillContent, listAttempts: mocks.listAttempts, getReferenceBand: mocks.getReferenceBand, createAttempt: mocks.createAttempt, submitOnDeviceExtraction: mocks.submitExtraction }));
vi.mock('expo-image', () => ({ Image: () => <div>Phase frame</div> }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.preparedMissing = false;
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
  mocks.cleanUrls.mockResolvedValue({ stillUploadUrls: { setup: 'https://upload.example/frame' } });
  mocks.prepare.mockImplementation(async (uri: string) => ({ uri, durationMs: 5000, mimeType: 'video/quicktime', bytes: 1000, exported: false }));
  mocks.videoUpload.mockResolvedValue(undefined);
  mocks.submitVideo.mockResolvedValue({ status: 'tracking' });
  mocks.getAttempt.mockResolvedValue({ status: 'analyzing', extraction: { id: 'new-extraction' } });
  mocks.phaseFrames.mockResolvedValue({ side: 'right', phases: { setup: { frameIdx: 0, seekMs: 1250, image: [[0.5, 0.2, 0, 1]] } } });
  mocks.stills.mockResolvedValue(['file:///frame.jpg']);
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
    mocks.cleanUrls.mockResolvedValue({ stillUploadUrls: { setup: 'https://upload.example/frame' }, cleanStillUploadUrls: { setup: 'https://upload.example/clean' } });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.cleanUrls).toHaveBeenCalledWith('new-attempt', true);
    expect(mocks.upload.mock.calls[0].slice(0, 2)).toEqual(['file:///frame.jpg', 'https://upload.example/clean']);
    expect(mocks.upload.mock.invocationCallOrder[0]).toBeLessThan(mocks.renderPhaseOverlays.mock.invocationCallOrder[0]);
  });
  it('uploads, tracks, renders server-timed stills and navigates to the session', async () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ pathname: '/session', params: { justSubmittedAttemptId: 'new-attempt', skill: 'basketball-free-throw' } }));
    expect(mocks.decideSkill).toHaveBeenCalledWith('file:///attempt.mov', 5000, 'auto');
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.videoUpload).toHaveBeenCalledWith('new-attempt', 'file:///attempt.mov', expect.any(Function));
    expect(mocks.stills).toHaveBeenCalledWith('file:///attempt.mov', [1250]);
    expect(mocks.renderPhaseOverlays).toHaveBeenCalledWith('new-attempt', { setup: { stillPath: 'file:///frame.jpg', landmarks: [[0.5, 0.2, 0, 1]] } }, 'right', expect.any(Function));
    expect(mocks.upload).toHaveBeenCalledWith('file:///new-attempt_setup.jpg', 'https://upload.example/frame', 'image/jpeg');
  });

  it('uses the uploaded export for stills and replay', async () => {
    mocks.prepare.mockResolvedValueOnce({ uri: 'file:///Documents/upload.mp4', durationMs: 5000, exported: true });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.createAttempt).toHaveBeenCalledWith('basketball-free-throw', 'mp4');
    expect(mocks.stills).toHaveBeenCalledWith('file:///Documents/upload.mp4', [1250]);
    expect(mocks.replay).toHaveBeenCalledWith('new-attempt', { videoUri: 'file:///Documents/upload.mp4', phaseSeekMs: { setup: 1250 } });
  });

  it('shows byte upload progress, then tracking on the same media surface', async () => {
    let finishUpload!: () => void;
    let reportProgress!: (fraction: number) => void;
    let finishTracking!: (value: unknown) => void;
    mocks.videoUpload.mockImplementationOnce((_id, _uri, progress) => {
      reportProgress = progress;
      return new Promise<void>((resolve) => { finishUpload = resolve; });
    });
    mocks.getAttempt.mockImplementationOnce(() => new Promise((resolve) => { finishTracking = resolve; }));
    render(<RecordScreen />);
    const surface = screen.getByTestId('camera-background');
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByText('Uploading… 0%')).toBeTruthy();
    await act(async () => reportProgress(0.42));
    expect(screen.getByText('Uploading… 42%')).toBeTruthy();
    expect(screen.getByTestId('processing-progress-fill').style.width).toBe('42%');
    expect(screen.getByTestId('camera-background')).toBe(surface);
    act(() => mocks.blur());
    await act(async () => finishUpload());
    // Before the tracker's first report the GPU is still starting: an empty bar, no percent.
    expect(await screen.findByText('Starting the GPU…')).toBeTruthy();
    expect(screen.getByTestId('processing-progress-fill').style.width).toBe('0%');
    await act(async () => finishTracking({ status: 'analyzing', extraction: { id: 'new-extraction' } }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
  });

  it("fills the tracking bar from the tracker's real progress", async () => {
    // The next poll (2 s later, real time) falls through to the default: analyzing.
    mocks.getAttempt.mockResolvedValueOnce({ status: 'tracking', trackingProgress: { stage: 'body', fraction: 0.37 } });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByText('Tracking your swing… 37%')).toBeTruthy();
    expect(screen.getByTestId('processing-progress-fill').style.width).toBe('37%');
    await waitFor(() => expect(mocks.push).toHaveBeenCalled(), { timeout: 5_000 });
  });

  it('resumes a failed upload using the same preparation, skill and attempt', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.videoUpload.mockRejectedValueOnce(new Error('offline'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.decideSkill).toHaveBeenCalledOnce();
    expect(mocks.createAttempt).toHaveBeenCalledOnce();
    expect(mocks.videoUpload).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('starts a fresh attempt for a different clip after a failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.videoUpload.mockRejectedValueOnce(new Error('offline'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Retake' }));
    mocks.pick.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///second.mov', duration: 4000 }] });
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.prepare).toHaveBeenLastCalledWith('file:///second.mov');
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('shows the pipeline invalid message and starts a new attempt on retry', async () => {
    mocks.getAttempt.mockResolvedValueOnce({ status: 'invalid', error: { message: 'Get your whole swing in frame.' } });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Get your whole swing in frame.');
    fireEvent.click(screen.getByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    expect(mocks.videoUpload).toHaveBeenCalledTimes(2);
  });

  it('asks which skill it is and reuses the prepared clip after the answer', async () => {
    mocks.decideSkill.mockResolvedValueOnce({ choices: ['tennis-forehand', 'tennis-backhand-one-handed'] });
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await screen.findByText('Which one was that?');
    expect(mocks.createAttempt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tennis Backhand One Handed' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.createAttempt).toHaveBeenCalledWith('tennis-backhand-one-handed', 'mov');
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.decideSkill).toHaveBeenCalledOnce();
  });

  it('explains a missing uploaded file and clears the attempt before a fresh pick', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.phaseFrames.mockRejectedValueOnce(new Error('offline'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await screen.findByRole('alert');
    mocks.preparedMissing = true;
    fireEvent.click(screen.getByRole('button', { name: 'Upload & process' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The uploaded local video is missing. Record or choose the clip again.');
    expect(screen.queryByRole('button', { name: 'Upload & process' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Library' })).toBeTruthy();
    expect(mocks.videoUpload).toHaveBeenCalledOnce();
    // Selecting the same URI deliberately must still create a fresh attempt.
    mocks.preparedMissing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalled());
    expect(mocks.createAttempt).toHaveBeenCalledTimes(2);
    expect(mocks.videoUpload).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it('surfaces preparation failures and older native builds before upload', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.prepare.mockRejectedValueOnce(appUpdateRequiredError(['native video preparation']));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Update the app/);
    expect(mocks.videoUpload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retake' })).toBeTruthy();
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
