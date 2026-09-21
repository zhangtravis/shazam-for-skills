// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DrillContent } from '../lib/api';
import DrillCard from './DrillCard';

afterEach(cleanup);

const testDrill: DrillContent = {
  name: 'Catch the racket finish',
  why: 'This teaches you to extend through the ball.',
  how: 'Stand at the baseline. Toss a ball high. Swing and catch the racket at full extension. Repeat ten times.',
  fixes: [],
};

describe('DrillCard', () => {
  it('shows name and why by default, with how hidden', () => {
    render(<DrillCard drill={testDrill} />);
    expect(screen.getByText('Catch the racket finish')).toBeTruthy();
    expect(screen.getByText('This teaches you to extend through the ball.')).toBeTruthy();
    expect(screen.queryByText(/Stand at the baseline/)).toBeNull();
  });

  it('reveals how text when the How button is pressed', () => {
    render(<DrillCard drill={testDrill} />);
    const howButton = screen.getByRole('button', { name: 'How' });
    fireEvent.click(howButton);
    expect(screen.getByText(/Stand at the baseline/)).toBeTruthy();
  });

  it('changes button label to Hide when expanded', () => {
    render(<DrillCard drill={testDrill} />);
    const howButton = screen.getByRole('button', { name: 'How' });
    fireEvent.click(howButton);
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();
  });

  it('hides how text when toggled closed', () => {
    render(<DrillCard drill={testDrill} />);
    const howButton = screen.getByRole('button', { name: 'How' });
    fireEvent.click(howButton);
    expect(screen.getByText(/Stand at the baseline/)).toBeTruthy();
    fireEvent.click(howButton);
    expect(screen.queryByText(/Stand at the baseline/)).toBeNull();
  });

  it('sets aria-expanded on the button', () => {
    render(<DrillCard drill={testDrill} />);
    const howButton = screen.getByRole('button', { name: 'How' });
    expect(howButton.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(howButton);
    expect(howButton.getAttribute('aria-expanded')).toBe('true');
  });
});
