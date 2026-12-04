
import {strict as a} from 'node:assert';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {readProblem,readRules} from '../src/domain/problem.js';
import {rollup,expand} from '../src/analysis/rollup.js';
import {close} from './support.js';

function rollupExample() {
  const raw = JSON.parse(readFileSync(new URL('../../examples/rollup.json', import.meta.url), 'utf8'));
  return readProblem(raw);
}

test('两级聚合在真实班次上守恒，组节点货量等于明细之和', () => {
  const p = rollupExample();
  const r = rollup(p, readRules(), {costTolerance:0.1});
  a.equal(r.state, 'evaluated');
  close(r.conservation.left.delta, 0);
  close(r.conservation.right.delta, 0);
  close(r.conservation.total.delta, 0);
  close(r.conservation.total.group, r.conservation.total.detail);
  a.equal(r.groupProblem.left.length, 2);
  a.equal(r.groupProblem.right.length, 2);
  close(r.groupProblem.left.find(n => n.id === 'A')!.mass, 2);
  close(r.groupProblem.right.find(n => n.id === 'R')!.mass, 2);
});

test('可再展开组判 direct，隐蔽禁配组判 refine-support 并点名缺失连接', () => {
  const p = rollupExample();
  const r = rollup(p, readRules(), {costTolerance:0.1});
  a.equal(r.verdict, 'partial');
  const ap = r.blocks.find(b => b.key === 'A:P')!;
  const br = r.blocks.find(b => b.key === 'B:R')!;
  a.equal(ap.verdict, 'refine-support');
  a.equal(ap.fullSubstitute, false);
  a.deepEqual(ap.forbiddenPairs, [{from:'a1', to:'q'}]);
  a.ok(ap.reasons[0].includes('a1→q'));
  // The globally feasible mother graph still routes every margin.
  close(ap.capacity, 2);
  a.equal(br.verdict, 'refine-cost');
  a.equal(br.fullSubstitute, true);
  a.ok(br.costSpread > 0.1);
});

test('收紧代价容差后可再展开组恢复 direct，放松则回到代价差精化', () => {
  const p = rollupExample();
  const tight = rollup(p, readRules(), {costTolerance:2});
  a.equal(tight.blocks.find(b => b.key === 'B:R')!.verdict, 'direct');
  const loose = rollup(p, readRules(), {costTolerance:0.01});
  a.equal(loose.blocks.find(b => b.key === 'B:R')!.verdict, 'refine-cost');
});

test('组级目标权重只落到可达明细边，禁配边不被平均摊到', () => {
  const p = rollupExample();
  const r = rollup(p, readRules(), {
    costTolerance:0.1, direction:true,
    weights:[{fromGroup:'B', toGroup:'R', weight:1, low:0, high:1.4}],
  });
  a.equal(r.direction!.state, 'computed');
  const arcIndex = new Map(p.arcs.map((x,i) => [x.id, i]));
  // The forbidden pair a1→q has no arc at all; existing A:P arcs carry no
  // weight because no B:R weight may be averaged onto them.
  for (const id of ['a1p','a2q','a2p']) {
    close(r.direction!.detailDirection[arcIndex.get(id)!], 0);
  }
  for (const id of ['b1r','b1s','b2r','b2s']) {
    close(r.direction!.detailDirection[arcIndex.get(id)!], 1);
  }
});

test('超出真实可实现组量的声明区间被拒绝，方向不外推到不可达边', () => {
  const p = rollupExample();
  const r = rollup(p, readRules(), {
    costTolerance:0.1, direction:true,
    weights:[{fromGroup:'B', toGroup:'R', weight:1, low:0, high:9}],
  });
  a.equal(r.direction!.state, 'unavailable');
  a.equal(r.direction!.rejected.length, 1);
  a.match(r.direction!.rejected[0].reason, /可实现组量/);
  a.deepEqual(r.direction!.mapped, []);
});

test('明细边变更只作废所在组证据，分组规则变更作废全部证据', () => {
  const p = rollupExample();
  const first = rollup(p, readRules(), {costTolerance:0.1});
  const edgeChange = rollup(p, readRules(), {
    costTolerance:0.1, previous:first, changedArcs:['b2s'],
  });
  a.equal(edgeChange.reuse!.reused, 1);
  a.equal(edgeChange.reuse!.invalidated, 1);
  a.equal(edgeChange.blocks.find(b => b.key === 'A:P')!.reusable, true);
  a.equal(edgeChange.blocks.find(b => b.key === 'B:R')!.reusable, false);
  const groupingChange = rollup(p, readRules(), {
    costTolerance:0.1, previous:first, groupingChanged:true,
  });
  a.equal(groupingChange.reuse!.reused, 0);
  a.equal(groupingChange.reuse!.invalidated, 2);
  // Unchanged fingerprint means an untouched block stays independently reusable.
  const noChange = rollup(p, readRules(), {costTolerance:0.1, previous:first});
  a.equal(noChange.reuse!.reused, 2);
});

test('展开在真实班次上两侧守恒，并按支撑/代价差分别保留需精化组', () => {
  const p = rollupExample();
  const out = expand(p, readRules(), {
    costTolerance:0.1,
    flows:[
      {fromGroup:'A', toGroup:'P', flow:2},
      {fromGroup:'B', toGroup:'R', flow:2},
    ],
  });
  a.equal(out.state, 'expanded');
  if (out.state !== 'expanded') return;
  a.ok(out.conservation.marginResidual < 1e-9);
  close(out.conservation.detailAccounted, 4);
  close(out.conservation.groupRequested, 4);
  close(out.conservation.delta, 0, 1e-9);
  const ap = out.checks.find(c => c.fromGroup === 'A' && c.toGroup === 'P')!;
  const br = out.checks.find(c => c.fromGroup === 'B' && c.toGroup === 'R')!;
  a.equal(ap.state, 'needs-refinement');
  a.equal(ap.reason, 'support');
  a.equal(br.state, 'needs-refinement');
  a.equal(br.reason, 'cost-gap');
  // Detail flows reproduce the requested group total on each real block.
  close(ap.detailFlow, 2, 1e-9);
  close(br.detailFlow, 2, 1e-9);
});

test('超过组块真实容量的目标被标 blocked，而容量内的可再展开组判 direct', () => {
  const p = rollupExample();
  // With a loose tolerance B:R is fully direct.
  const out = expand(p, readRules(), {
    costTolerance:2,
    flows:[
      {fromGroup:'B', toGroup:'R', flow:2},
      {fromGroup:'A', toGroup:'P', flow:5},
    ],
  });
  a.equal(out.state, 'expanded');
  if (out.state !== 'expanded') return;
  const br = out.checks.find(c => c.fromGroup === 'B' && c.toGroup === 'R')!;
  const ap = out.checks.find(c => c.fromGroup === 'A' && c.toGroup === 'P')!;
  a.equal(br.state, 'direct');
  a.equal(br.reason, 'none');
  a.equal(ap.state, 'blocked');
  a.equal(ap.reason, 'support');
});

test('组级求解给出的每组货量与可实现容量并列，且不隐瞒超容量风险', () => {
  const p = rollupExample();
  const r = rollup(p, readRules(), {costTolerance:0.1});
  a.ok(r.plan);
  for (const f of r.plan!.flows) {
    a.equal(typeof f.flow, 'number');
    a.equal(f.fitsCapacity, f.flow <= f.capacity + 1e-9);
  }
});
