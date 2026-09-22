// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhaseFeedback, StillUrls } from '../lib/api';
import ComparisonHero, { type ComparisonHeroProps } from './ComparisonHero';
vi.mock('./ComparisonStill',()=>({default:(props:any)=><div data-testid={`frame-${props.tag}`} data-joint={props.joint ?? ''} data-side={props.side} data-pose={String(props.showPose)} data-uri={props.uri}>
 <button onClick={props.onPress}>Enlarge {props.tag}</button><button onClick={props.onError}>Fail {props.tag}</button></div>}));
vi.mock('../lib/api',()=>({listSkills:vi.fn().mockResolvedValue([])}));
afterEach(cleanup);
const flagged:PhaseFeedback={severity:'minor',headline:'Elbow opens early',observation:'The elbow straightens before contact.',whyItMatters:'Keep room to extend.',correction:'Keep a soft bend through contact.',cue:'Keep a soft bend through contact.',priorityJoint:'elbow'};
const clean:PhaseFeedback={...flagged,severity:'good',headline:'Balanced setup',cue:null,correction:null,priorityJoint:'elbow'};
function props():ComparisonHeroProps {
 const frames={side:'right',frames:{contact:[[.5,.5] as [number,number]],ready:[[.4,.4] as [number,number]]},visibility:{contact:[1],ready:[1]},cleanStillUrls:{contact:'you-clean',ready:'you-ready'}};
 return {phaseOrder:['ready','contact'],selected:'contact',onSelect:vi.fn(),feedback:{contact:flagged,ready:clean},athleteFrames:frames,referenceFrames:{...frames,side:'left',cleanStillUrls:{contact:'ref-clean',ready:'ref-ready'}},athleteSide:'right',stillUrls:{contact:'you-legacy'} as unknown as StillUrls,referenceStillUrls:{contact:'ref-legacy'} as unknown as StillUrls,measured:true,failed:false};
}
describe('comparison-first hero',()=>{
 it('shows both clean images and the actual cue with independent handedness',()=>{
  render(<ComparisonHero {...props()}/>);
  expect(screen.getByTestId('frame-You').dataset.uri).toBe('you-clean');
  expect(screen.getByTestId('frame-Reference').dataset.uri).toBe('ref-clean');
  expect(screen.getByTestId('frame-Reference').dataset.side).toBe('left');
  expect(screen.getByText(flagged.cue!)).toBeTruthy();
  expect(screen.getByTestId('frame-You').dataset.joint).toBe('elbow');
 });
 it('toggles pose, preserving the setting and selection across enlargement',()=>{
  const p=props();render(<ComparisonHero {...p}/>);
  fireEvent.click(screen.getByRole('switch',{name:'Show pose'}));
  expect(screen.getByTestId('frame-You').dataset.pose).toBe('false');
  fireEvent.click(screen.getByText('Enlarge You'));
  expect(screen.queryByTestId('frame-Reference')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Back to comparison'}));
  expect(screen.getByTestId('frame-Reference').dataset.pose).toBe('false');
  expect(p.onSelect).not.toHaveBeenCalled();
 });
 it('changes phases and removes all highlights from a clean phase',()=>{
  const p=props();const view=render(<ComparisonHero {...p}/>);
  fireEvent.click(screen.getByRole('button',{name:/Ready,/}));expect(p.onSelect).toHaveBeenCalledWith('ready');
  view.rerender(<ComparisonHero {...p} selected="ready"/>);
  expect(screen.getByTestId('frame-You').dataset.joint).toBe('');
  expect(screen.getByText('Balanced setup')).toBeTruthy();expect(screen.queryByText(flagged.cue!)).toBeNull();
 });
 it('shows pending, failed, and unmeasured states without inventing a correction',()=>{
  const p=props();const view=render(<ComparisonHero {...p} feedback={undefined}/>);
  expect(screen.getByText('Coaching is on its way')).toBeTruthy();
  view.rerender(<ComparisonHero {...p} feedback={undefined} failed/>);expect(screen.getByText('No coaching available for this attempt')).toBeTruthy();
  view.rerender(<ComparisonHero {...p} measured={false}/>);expect(screen.getByText('Not measured for this skill yet')).toBeTruthy();
  expect(screen.getByTestId('frame-You').dataset.joint).toBe('');
 });
 it('keeps legacy images without promising their baked-in pose can hide',()=>{
  render(<ComparisonHero {...props()} athleteFrames={null} referenceFrames={null}/>);
  expect(screen.getByTestId('frame-You').dataset.uri).toBe('you-legacy');
  expect(screen.queryByRole('switch')).toBeNull();expect(screen.getByText('Pose embedded in older images')).toBeTruthy();
 });
 it('falls back from a failed clean image and leaves other phases usable',()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const p=props();const view=render(<ComparisonHero {...p}/>);
  fireEvent.click(screen.getByText('Fail You'));
  expect(screen.getByTestId('frame-You').dataset.uri).toBe('you-legacy');expect(screen.queryByRole('switch')).toBeNull();
  view.rerender(<ComparisonHero {...p} selected="ready"/>);expect(screen.getByTestId('frame-You').dataset.uri).toBe('you-ready');expect(screen.getByRole('switch')).toBeTruthy();warn.mockRestore();
 });
 it('can show missing frames without landmarks or image metadata',()=>{
  render(<ComparisonHero {...props()} athleteFrames={null} referenceFrames={null} stillUrls={null} referenceStillUrls={null}/>);
  expect(screen.getByText(flagged.cue!)).toBeTruthy();expect(screen.queryByRole('switch')).toBeNull();
 });
});
