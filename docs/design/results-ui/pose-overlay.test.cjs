const {test}=require('node:test');
const assert=require('node:assert/strict');
const {projectPosePoint,poseGeometry,poseMarkup}=require('./pose-overlay.cjs');
const assets=require('./real-frame-data.json');
test('projection shares the photo crop transform',()=>{
 assert.deepEqual(projectPosePoint([.5,.5,0,1],{left:-50,top:-50,width:200,height:200}),[90,120]);
 for(const point of [null,[NaN,.5,0,1],[.2,.3,0,.49],[.2,.3]])assert.equal(projectPosePoint(point,{left:0,top:0,width:100,height:100}),null);
});
test('real contact elbows align to own landmarks with two highlighted arm segments',()=>{
 for(const asset of assets[2]){
  const geometry=poseGeometry(asset,true);
  assert.deepEqual(geometry.focus,projectPosePoint(asset.landmarks[14],asset.style));
  assert.equal(geometry.segments.filter(line=>line.focus).length,2);
  assert.ok(geometry.segments.length>8);
  assert.match(poseMarkup(asset,true),/focus-ring/);
 }
});
test('focus is omitted for missing, uncertain, offscreen or unknown-side joints',()=>{
 const source=assets[2][0];
 assert.equal(poseGeometry(source,false).focus,null);
 assert.equal(poseGeometry({...source,side:null},true).focus,null);
 assert.equal(poseGeometry({...source,landmarks:[]},true).segments.length,0);
 for(const point of [[.5,.5,0,.1],[10,10,0,1]]){
  const landmarks=source.landmarks.slice();landmarks[14]=point;
  assert.equal(poseGeometry({...source,landmarks},true).focus,null);
 }
 const landmarks=source.landmarks.slice();landmarks[13]=[.5,.5,0,1];
 assert.deepEqual(poseGeometry({...source,landmarks,side:'left'},true).focus,projectPosePoint(landmarks[13],source.style));
});
