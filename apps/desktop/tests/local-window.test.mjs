import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultLocalWindowView,localWindowRect,validLocalWindowView} from '../src/renderer/local-window.mjs';

test('effective clipping never overwrites preferred geometry and grows back',()=>{
  const state={...defaultLocalWindowView(),placement:{mode:'manual',x:700,y:500},size:{width:420,height:430}};
  const original=structuredClone(state),defaultRect={x:20,y:20,width:380,height:380};
  assert.deepEqual(localWindowRect(state,{bounds:{x:0,y:0,width:320,height:240},defaultRect}),{x:0,y:0,width:320,height:240});
  assert.deepEqual(localWindowRect(state,{bounds:{x:0,y:0,width:1400,height:1000},defaultRect}),{x:700,y:500,width:420,height:430});
  assert.deepEqual(state,original);
});
test('auto placement uses the measured surface and collapsed height remains reachable',()=>{
  const state={...defaultLocalWindowView(),collapsed:true};
  assert.deepEqual(localWindowRect(state,{bounds:{x:100,y:60,width:200,height:20},defaultRect:{x:-50,y:800,width:380,height:400}}),{x:100,y:60,width:200,height:20});
  assert.deepEqual(state.placement,{mode:'auto'});
});
test('unknown schemas and nonfinite legacy coordinates are not accepted as views',()=>{
  assert.equal(validLocalWindowView(defaultLocalWindowView()),true);
  for(const invalid of [{schema:2},{revision:-1},{placement:{mode:'manual',x:Infinity,y:2}},{size:{width:0,height:30}}])assert.equal(Boolean(validLocalWindowView({...defaultLocalWindowView(),...invalid})),false);
});

test('protected text near either edge stays clear after clamping into an offset pane',()=>{
  const bounds={x:120,y:70,width:510,height:720};
  const state=defaultLocalWindowView();
  for(const y of [60,775]) {
    const avoid={x:120,y,width:510,height:24};
    const rect=localWindowRect(state,{bounds,defaultRect:{x:625,y,width:380,height:380,avoid}});
    assert.equal(rect.x,250);
    assert.equal(rect.height,380);
    assert.ok(rect.y>=70 && rect.y+rect.height<=790);
    assert.ok(y===60 ? rect.y>=y+24 : rect.y+rect.height<=y);
  }
});

test('room is compared to the effective size, including exact fits and folded headers',()=>{
  const bounds={x:80,y:40,width:440,height:600};
  const avoid={x:80,y:360,width:440,height:24};
  const defaultRect={x:210,y:360,width:380,height:380,avoid};
  const state={...defaultLocalWindowView(),size:{width:250,height:320}};
  assert.deepEqual(localWindowRect(state,{bounds,defaultRect}),{x:210,y:40,width:250,height:320});
  const folded=localWindowRect({...state,collapsed:true},{bounds,defaultRect});
  assert.equal(folded.height,36);
  assert.ok(folded.y>=40 && folded.y+folded.height<=avoid.y);
});

test('a side fit keeps the requested size; an already clear default stays put',()=>{
  const bounds={x:100,y:50,width:600,height:360};
  const state={...defaultLocalWindowView(),size:{width:220,height:310}};
  const defaultRect={x:280,y:80,width:380,height:380};
  for(const x of [100,320]) {
    const avoid={x,y:200,width:380,height:30};
    assert.deepEqual(localWindowRect(state,{bounds,defaultRect:{...defaultRect,avoid}}),
      {x:x===100?480:100,y:80,width:220,height:310});
  }
  const avoid={x:500,y:200,width:190,height:30};
  assert.deepEqual(localWindowRect(state,{bounds,defaultRect:{...defaultRect,avoid}}),{x:280,y:80,width:220,height:310});
});

test('a temporary height reduction clears the source without persisting or squeezing out the composer',()=>{
  const bounds={x:80,y:50,width:350,height:600};
  const avoid={x:80,y:300,width:350,height:30};
  const defaultRect={x:100,y:300,width:380,height:380,avoid};
  const state={...defaultLocalWindowView(),size:{width:400,height:420}}, original=structuredClone(state);
  assert.deepEqual(localWindowRect(state,{bounds,defaultRect}),{x:80,y:330,width:350,height:320});
  const short=localWindowRect(state,{bounds:{...bounds,height:190},defaultRect:{...defaultRect,avoid:{...avoid,y:130}}});
  assert.deepEqual(short,{x:80,y:50,width:350,height:190});
  const tall=localWindowRect(state,{bounds:{...bounds,height:800},defaultRect});
  assert.equal(tall.height,420);
  assert.ok(tall.y>=330 && tall.y+tall.height<=850);
  assert.deepEqual(state,original);
});

test('manual, page-based, missing and empty protection retain the original clamped placement',()=>{
  const bounds={x:110,y:50,width:500,height:900};
  const avoid={x:110,y:150,width:500,height:30};
  const defaultRect={x:400,y:150,width:380,height:380,avoid};
  const state=defaultLocalWindowView();
  const manual={...state,placement:{mode:'manual',x:130,y:120}};
  assert.deepEqual(localWindowRect(manual,{bounds,defaultRect}),{x:130,y:120,width:380,height:380});
  const page={...state,schema:2,placement:{mode:'auto',space:'source-page'}};
  const clamped={x:230,y:150,width:380,height:380};
  assert.deepEqual(localWindowRect(page,{bounds,defaultRect}),clamped);
  for(const source of [undefined,{...avoid,width:0},{...avoid,x:NaN}]) {
    assert.deepEqual(localWindowRect(state,{bounds,defaultRect:{...defaultRect,avoid:source}}),clamped);
  }
});
