// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StudioHeader from './StudioHeader';
import CaptureGuide from './CaptureGuide';
import SkillPicker, { skillLabel } from './SkillPicker';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import appConfig from '../app.config.js';

const { push, dismissTo, listSkills } = vi.hoisted(() => ({ push: vi.fn(), dismissTo: vi.fn(), listSkills: vi.fn() }));
// jsdom does not run CSS transitions; retain the real modal and skip only its animation.
vi.mock('react-native', async (importOriginal) => {
  const native = await importOriginal<typeof import('react-native')>();
  return { ...native, Modal: (props: import('react-native').ModalProps) => <native.Modal {...props} animationType="none" /> };
});
vi.mock('expo-router', () => ({ router: { push, dismissTo } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('../lib/api', () => ({ listSkills }));

beforeEach(() => { vi.clearAllMocks(); listSkills.mockResolvedValue(['basketball-free-throw', 'golf-iron-swing']); });
afterEach(cleanup);

describe('brand', () => {
  // The header wordmark and the installed app name are one brand. Nothing else
  // asserts the rename, so without this a future rename lands in app.config.js
  // and leaves the header saying something different for a release or two.
  it('carries the same name as the installed app', () => {
    render(<StudioHeader active="record" />);
    expect(screen.getByLabelText(appConfig.name)).toBeTruthy();
    expect(appConfig.name).toBe('Skill Issue');
  });
  it('ships every icon variant the app config points at', () => {
    const icon = appConfig.ios.icon;
    for (const p of [appConfig.icon, icon.light, icon.dark, icon.tinted,
                     appConfig.android.adaptiveIcon.foregroundImage, appConfig.web.favicon]) {
      expect(existsSync(resolve(__dirname, '..', p))).toBe(true);
    }
  });
});

describe('studio navigation', () => {
  it('opens the existing session route with the chosen skill', () => {
    render(<StudioHeader active="record" skill="golf-iron-swing" />);
    fireEvent.click(screen.getByRole('button', { name: 'Sessions' }));
    expect(push).toHaveBeenCalledWith({ pathname: '/session', params: { skill: 'golf-iron-swing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(dismissTo).not.toHaveBeenCalled();
  });
  it('returns to recording without stacking another session', () => {
    render(<StudioHeader active="session" />);
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(dismissTo).toHaveBeenCalledWith('/');
  });
  it('explains the existing duration limit', () => {
    render(<CaptureGuide />);
    expect(screen.getByText(/up to 20 seconds/)).toBeTruthy();
    expect(screen.getByText(/relevant body parts in frame/)).toBeTruthy();
    expect(screen.getByText(/your hands or your whole body/)).toBeTruthy();
  });
});

describe('skill picker', () => {
  it('labels dynamic skill and phase names without a fixed sport list', () => {
    expect(skillLabel('golf-iron-swing')).toBe('Golf Iron Swing');
    expect(skillLabel('followThrough')).toBe('Follow Through');
    expect(skillLabel('')).toBe('');
  });
  it('chooses an API skill and closes the dialog', async () => {
    const onChange = vi.fn();
    render(<SkillPicker value="basketball-free-throw" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Choose skill/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Golf Iron Swing' }));
    expect(onChange).toHaveBeenCalledWith('golf-iron-swing');
    await waitFor(() => expect(screen.queryByText('What are you practicing?')).toBeNull());
  });
  it('keeps the current selection when the API has no skills', async () => {
    listSkills.mockResolvedValue([]);
    render(<SkillPicker value="golf-iron-swing" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Choose skill/ }));
    expect(await screen.findAllByText('Golf Iron Swing')).toHaveLength(2);
  });
  it('surfaces a failed fetch and allows a retry', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    listSkills.mockRejectedValueOnce(new Error('offline'));
    render(<SkillPicker value="basketball-free-throw" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Choose skill/ }));
    expect(await screen.findByText("Couldn't load skills.")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Golf Iron Swing' })).toBeTruthy();
    log.mockRestore();
  });
});
