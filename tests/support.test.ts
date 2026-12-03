
import {strict as a} from 'node:assert';
import test from 'node:test';
import {readProblem,readRules} from '../src/domain/problem.js';
import {activeSupport,degreeSummary} from '../src/support/active.js';
import {massRanges} from '../src/support/range.js';
import {minimumCost} from '../src/support/minimum.js';
import {close,example,forced,kernel,triple} from './support.js';

test('输入排列、两侧重名和未知字段分别处理', () => {
  const p=example();
  const aInput=kernel(p);
  p.arcs.reverse();
  p.left.reverse();
  const bInput=kernel(readProblem(p));
  a.equal(aInput.inputHash,bInput.inputHash);
  const changed=structuredClone(p);
  changed.right[0].id='a';
  changed.arcs.filter(e=>e.to==='x').forEach(e=>{e.to='a';});
  a.equal(activeSupport(readProblem(changed)).state,'feasible');
  a.throws(()=>readProblem({...p,clock:1}),/未知字段/);
  a.throws(()=>readRules({tolerance:2}),/残差上限/);
  a.throws(()=>readProblem({...p,arcs:[...p.arcs,{...p.arcs[0],id:'alt'}]}),/两端组合/);
  a.throws(()=>readProblem({...p,arcs:[{...p.arcs[0],from:'unknown'}]}),/未登记/);
  a.throws(()=>readProblem({...p,coefficients:[1]}),/条目数/);
});

test('不可行的同总量可给真实限制割，两侧总量错误独立诊断', () => {
  const p=example();
  p.arcs=p.arcs.filter(e=>e.to==='x');
  const r=activeSupport(p);
  a.equal(r.state,'infeasible');
  if (r.state==='infeasible') {
    a.equal(r.stop.kind,'cut');
    a.deepEqual(r.stop.sourceIds,['a','b']);
    a.deepEqual(r.stop.destinationIds,['x']);
    a.equal(r.stop.desired,2);
    a.equal(r.stop.reachable,1);
    a.equal(r.stop.shortage,1);
  }
  p.right[1].mass=2;
  const total=activeSupport(p);
  a.equal(total.state,'infeasible');
  if (total.state==='infeasible') {
    a.equal(total.stop.kind,'total-mismatch');
    a.deepEqual(total.stop.sourceIds,[]);
    a.equal(total.stop.reachable,2);
    a.equal(total.stop.desired,3);
  }
});

test('局部允许且有优惠的连接仍可能被另一个批次逼成结构零', () => {
  const p=forced();
  const k=kernel(p);
  const active=k.support;
  a.deepEqual(active.excluded,[{id:'az',cause:'forced-zero'}]);
  a.equal(active.components.length,2);
  a.deepEqual(degreeSummary(active).components.map(c=>c.independentDirections),[1,0]);
  a.equal(degreeSummary(active).independentDirections,1);
  p.left[1].mass=0;
  p.right[1].mass=0;
  const shrunk=kernel(p);
  a.ok(shrunk.support.excluded.some(e=>e.id==='ay'&&e.cause==='zero-margin'));
  a.ok(shrunk.support.excluded.some(e=>e.id==='bx'&&e.cause==='zero-margin'));
});

test('逐边可行上下界与一个自由度的分配曲线一致', () => {
  const p=forced();
  const ranged=massRanges(p,{arcs:['bx','az','cz','ax','by']});
  a.equal(ranged.state,'feasible');
  if (ranged.state!=='feasible') return;
  const lookup=new Map(ranged.arcs.map(v=>[v.id,v]));
  a.equal(ranged.scope,'each-arc-separately');
  for (const id of ['ax','bx','by']) {
    close(lookup.get(id)!.minimum,0);
    close(lookup.get(id)!.maximum,1);
    a.equal(lookup.get(id)!.constrained,false);
  }
  a.equal(lookup.get('az')!.maximum,0);
  a.equal(lookup.get('cz')!.minimum,1);
  a.equal(lookup.get('cz')!.constrained,true);
  p.left[0].mass=1.5;
  p.left[1].mass=.5;
  const shifted=massRanges(p,{arcs:['ax','bx']});
  a.equal(shifted.state,'feasible');
  if (shifted.state==='feasible') {
    close(shifted.arcs[0].minimum,.5);
    close(shifted.arcs[0].maximum,1);
    close(shifted.arcs[1].maximum,.5);
  }
  a.throws(()=>massRanges(p,{arcs:['ax','ax']}),/重复/);
  a.throws(()=>massRanges(p,{arcs:['q']}),/未登记/);
});

test('最小代价证书与解析两侧约束一致，预算截止不声称最优', () => {
  const p=triple();
  const partial=minimumCost(p,1);
  a.equal(partial.state,'budget');
  if ('objective' in partial) {
    a.equal(partial.objective,null);
    a.equal(partial.lowerBound,null);
    a.ok(partial.dispatched<partial.target);
  }
  p.left[0].mass=1.5;
  p.left[1].mass=.5;
  p.arcs.find(e=>e.id==='ax')!.base=-1;
  const full=minimumCost(p,20);
  a.equal(full.state,'optimal');
  if ('objective' in full) {
    close(full.dispatched,3);
    close(full.objective!,1.7);
    close(full.lowerBound!,1.7);
    close(full.certificateGap!,0);
    close(full.routes.find(e=>e.id==='ax')!.value,1);
    close(full.routes.find(e=>e.id==='ay')!.value,.5);
  }
});
