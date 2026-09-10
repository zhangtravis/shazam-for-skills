// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordScreen from '../app/index';
import SessionScreen from '../app/session';

const mocks = vi.hoisted(() => ({
  push: vi.fn(), dismissTo: vi.fn(), blur: () => {}, permission: { granted: false, status: 'denied' }, requestCamera: vi.fn(),
  requestLibrary: vi.fn(), pick: vi.fn(), listSkills: vi.fn(), getSkillContent: vi.fn(), listAttempts: vi.fn(),
  record: vi.fn(), stopRecording: vi.fn(),
  analyze: vi.fn(), getReferenceBand: vi.fn(), createAttempt: vi.fn(), submitExtraction: vi.fn(), stills: vi.fn(), upload: vi.fn(), submitAttempt: vi.fn(),
}));
vi.mock('react-native', async (original) => {
  const native = await original<typeof import('react-native')>();
  return { ...native, AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(true), addEventListener: () => ({ remove() {} }) }, Modal: (props: import('react-native').ModalProps) => <native.Modal {...props} animationType="none" /> };
});
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react');
  return { router: { push: mocks.push, dismissTo: mocks.dismissTo }, useLocalSearchParams: () => ({}), useFocusEffect: (callback: () => () => void) => useEffect(() => { mocks.blur = callback(); return mocks.blur; }, [callback]) };
});
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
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
vi.mock('expo-video', () => ({ useVideoPlayer: () => ({}), VideoView: () => <div>Video preview</div> }));
vi.mock('../lib/skillPreference', () => ({ readStoredSkill: () => null, resolveInitialSkill: () => 'basketball-free-throw', storeSkill: vi.fn() }));
vi.mock('../lib/localVideoStorage', () => ({ persistRecordingLocally: (uri: string) => uri }));
vi.mock('../lib/onDeviceExtraction', () => ({ analyzeOnDevice: mocks.analyze, extractPhaseStills: mocks.stills }));
vi.mock('../lib/upload', () => ({ uploadFile: mocks.upload }));
vi.mock('../lib/useAttemptPolling', () => ({ useAttemptPolling: () => ({ attempt: null }) }));
vi.mock('../lib/api', () => ({ listSkills: mocks.listSkills, getSkillContent: mocks.getSkillContent, listAttempts: mocks.listAttempts, getReferenceBand: mocks.getReferenceBand, createAttempt: mocks.createAttempt, submitOnDeviceExtraction: mocks.submitExtraction, submitAttempt: mocks.submitAttempt }));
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
  mocks.analyze.mockResolvedValue({ frames: [], analysis: { valid: true, validity: { valid: true }, phases: { setup: 0 }, fps: 30 } });
  mocks.createAttempt.mockResolvedValue({ attemptId: 'new-attempt' });
  mocks.submitExtraction.mockResolvedValue({ stillUploadUrls: { setup: 'https://upload.example/frame' } });
  mocks.stills.mockResolvedValue({ setup: 'file:///frame.jpg' });
  mocks.upload.mockResolvedValue(undefined);
  mocks.submitAttempt.mockResolvedValue({ status: 'pending' });
});
afterEach(cleanup);

describe('capture flow', () => {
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
    expect(screen.getByRole('button', { name: 'Upload & process' })).toBeTruthy();
  });
  it('retakes a library clip using the existing camera stage', async () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retake' }));
    expect(screen.queryByText('Video preview')).toBeNull();
    expect(screen.getByText('Capture your attempt')).toBeTruthy();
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
  it('runs the existing extraction, still upload and session navigation sequence', async () => {
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ pathname: '/session', params: { justSubmittedAttemptId: 'new-attempt', skill: 'basketball-free-throw' } }));
    expect(mocks.analyze).toHaveBeenCalledWith('file:///attempt.mov', { metrics: {} }, {}, {});
    expect(mocks.upload).toHaveBeenCalledWith('file:///frame.jpg', 'https://upload.example/frame', 'image/jpeg');
    expect(mocks.submitAttempt).toHaveBeenCalledWith('new-attempt');
  });
  it('returns to preview with an error when analysis fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.analyze.mockRejectedValueOnce(new Error('native extraction failed'));
    render(<RecordScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload & process' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retake' })).toBeTruthy();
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
  it('distinguishes a failed load from an empty history and retries', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listAttempts.mockRejectedValueOnce(new Error('offline'));
    render(<SessionScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry history' }));
    expect(await screen.findByRole('button', { name: 'Record an attempt' })).toBeTruthy();
    log.mockRestore();
  });
});
