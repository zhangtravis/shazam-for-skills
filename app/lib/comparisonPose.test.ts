import { describe, expect, it } from 'vitest';
import { comparisonPose, type PoseProjection } from './comparisonPose';
import { cropImageStyle, projectIntoCrop } from './bodyFrame';
import real from '../../pipeline/test/fixtures/real-clip-tennis-forehand-ref-a8749840ad.json';
const image = real.frames[47].image;
const input: PoseProjection = { landmarks: image.map(p=>[p[0],p[1]]), visibility: image.map(p=>p[3]), side:'right', joint:'elbow', aspect:16/9, box:{width:180,height:240}, crop:{x:.1,y:0,width:.421875,height:1} };
describe('comparison pose from real frame',()=>{
  it('places the circle at the same crop point as the actual elbow',()=>{
    const result=comparisonPose(input);
    const point=projectIntoCrop(input.landmarks![14],input.crop!,input.box,input.aspect)!;
    expect(result.focus).toEqual([point.x,point.y]);
    expect(result.bones.filter(b=>b.highlighted)).toHaveLength(2);
    expect(result.bones.length).toBeGreaterThan(8);
  });
  it('scales position with enlargement while keeping the same source point',()=>{
    const small=comparisonPose(input).focus!;
    const big=comparisonPose({...input,box:{width:360,height:480}}).focus!;
    expect(big).toEqual(small.map(n=>n*2));
    expect(cropImageStyle(input.crop!,input.box,input.aspect).width).toBeGreaterThan(180);
  });
  it('omits uncertain, missing, and offscreen joints and never guesses laterality',()=>{
    expect(comparisonPose({...input,side:null}).focus).toBeNull();
    expect(comparisonPose({...input,landmarks:null}).bones).toEqual([]);
    expect(comparisonPose({...input,visibility:undefined}).bones).toEqual([]);
    const visibility=input.visibility!.slice();visibility[14]=.2;
    expect(comparisonPose({...input,visibility}).focus).toBeNull();
    expect(comparisonPose({...input,visibility}).bones.filter(b=>b.highlighted)).toEqual([]);
    const landmarks=input.landmarks!.slice();landmarks[14]=[8,8];
    expect(comparisonPose({...input,landmarks}).focus).toBeNull();
    expect(comparisonPose({...input,joint:null}).bones.some(b=>b.highlighted)).toBe(false);
  });
  it('uses the left joint for a left-handed reference, and handles contain mode',()=>{
    const result=comparisonPose({...input,side:'left',crop:null});
    expect(result.focus).not.toBeNull();
    expect(result.focus).not.toEqual(comparisonPose({...input,crop:null}).focus);
  });
});
