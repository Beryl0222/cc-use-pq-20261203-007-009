
import {strict as a} from 'node:assert';
import test from 'node:test';
import {readRules,reweight} from '../src/domain/problem.js';
import {fit} from '../src/analysis/calibrate.js';
import {identification} from '../src/analysis/identification.js';
import {reportObservations} from '../src/analysis/observations.js';
import {closures} from '../src/analysis/closures.js';
import {difference} from '../src/analysis/metrics.js';
import {frontier} from '../src/analysis/frontier.js';
import {schedule} from '../src/analysis/jobs.js';
import {selection} from '../src/analysis/selection.js';
import {solve} from '../src/artifact/run.js';
import {close,example,forced,triple} from './support.js';

test('一维可辨系数的拟合分段续算与整轮相同，公共代价保持不变', () => {
  const p=example();
  const r=readRules();
  const settings={observations:[{arc:'ax',value:.55,weight:1},{arc:'by',value:.55,weight:1}],
    low:[0,0],high:[3,1],step:1.5,ridge:0,rounds:8,evaluations:100};
  const first=fit(p,r,settings);
  a.equal(first.history.length,8);
  close(first.checkpoint.coefficients[1],0,1e-12);
  a.ok(first.checkpoint.coefficients[0]>0);
  a.ok(first.loss!<first.start!);
  for (let i=1;i<first.history.length;i++) a.ok(first.history[i].loss<first.history[i-1].loss);
  const continued=fit(p,r,settings,first.checkpoint);
  const oneShot=fit(p,r,{...settings,rounds:16});
  a.equal(continued.checkpoint.rounds,oneShot.checkpoint.rounds);
  a.deepEqual(continued.checkpoint.coefficients,oneShot.checkpoint.coefficients);
  a.ok(continued.loss!<first.loss!);
  a.equal(continued.observedCoverage[0].arc,'ax');
  close(continued.result!.mass,2);
  a.throws(()=>fit(p,r,{...settings,ridge:.2},first.checkpoint),/前件已改变/);
});

test('结构零上的非零观测拒绝拟合，输出区别不收敛与没有方向预算', () => {
  const p=forced();
  const start={observations:[{arc:'az',value:.2,weight:1}]};
  a.throws(()=>fit(p,readRules(),start),/结构零冲突/);
  const waiting=fit(p,readRules({visits:0}),{observations:[{arc:'ax',value:.55,weight:1}]});
  a.equal(waiting.status,'balance-unavailable');
  a.equal(waiting.loss,null);
  a.equal(waiting.checkpoint.rounds,0);
  const blocked=fit(p,readRules(),{observations:[{arc:'ax',value:.55,weight:1}],linear:{visits:0}});
  a.equal(blocked.status,'gradient-unavailable');
  a.ok(blocked.loss!>0);
  a.equal(blocked.history.length,0);
});

test('混合读数能显示重叠，只有独立且有数值的读数进入偏差汇总', () => {
  const p=forced();
  const request={probes:[
    {name:'blend-a',arcs:['ax','az'],measured:.8,variance:.01},
    {name:'blend-b',arcs:['ay','ax'],measured:1,variance:.02},
    {name:'zero',arcs:['az'],measured:0,variance:.01},
    {name:'last',arcs:['cz'],measured:1.2,variance:.04},
    {name:'unavailable',arcs:['by'],measured:null,variance:.02},
  ]};
  const report=reportObservations(p,readRules(),request);
  a.equal(report.state,'converged');
  if (!('readings' in report)) return;
  a.equal(report.overlapping,3);
  a.deepEqual(report.readings[0].sharedWith,['blend-b','zero']);
  a.equal(report.readings[2].certainlyZero,true);
  a.equal(report.readings[2].calculated,0);
  a.equal(report.readings[4].standardized,null);
  a.equal(report.independent,1);
  close(report.unsharedRms!,1);
  const needed=reportObservations(p,readRules({visits:0}),request);
  if ('readings' in needed) {
    a.equal(needed.unsharedRms,null);
    a.ok(needed.readings.every(x=>x.calculated===null));
  }
});

test('辨识结果可分出有效特征和整体抵消的特征', () => {
  const p=example();
  const req={probes:[
    {name:'signal',arcs:['ax'],measured:.9,variance:.04},
    {name:'whole-row',arcs:['ax','ay'],measured:1,variance:1},
    {name:'not-read',arcs:['by'],measured:null,variance:1},
  ]};
  const outcome=identification(p,readRules(),req);
  a.equal(outcome.state,'checked');
  if ('decomposition' in outcome && outcome.decomposition) {
    a.equal(outcome.rank,1);
    a.deepEqual(outcome.excluded,['not-read']);
    a.ok(Math.abs(outcome.rows[0].derivative[0])>.3);
    close(outcome.rows[1].derivative[0],0);
    close(outcome.decomposition.axes[1].value,0);
    close(Math.abs(outcome.decomposition.axes[1].vector[1]),1);
    a.ok(outcome.decomposition.residual<1e-12);
  }
});

test('限制连接后仅列真实受影响范围，割证书不能假装成转移量', () => {
  const p=forced();
  const data=closures(p,readRules(),{closures:[
    {name:'unused',arcs:['az']},
    {name:'diagonal',arcs:['ax']},
    {name:'cut',arcs:['cz']},
  ]});
  a.equal(data.state,'compared');
  if (!('attempted' in data)) return;
  const [unused,diagonal,cut]=data.attempted;
  a.equal(unused.state,'converged');
  close(unused.retired,0);
  close(unused.deltaCost!,0);
  a.equal(diagonal.state,'converged');
  a.ok(diagonal.retired>.8);
  const plan=diagonal.plan!.find(v=>v.id==='ay')!;
  close(plan.after,1);
  a.equal(plan.disabled,false);
  a.equal(cut.state,'infeasible');
  a.equal(cut.obstruction?.shortage,1);
  a.equal(cut.plan,undefined);
});

test('启用时间温度对照后，判定区分条件不满足和预算不足', () => {
  const p=example();
  const req={
    options:[{name:'late',temperature:1,coefficients:[2,0]},{name:'regular',temperature:1,coefficients:[0,0]}],
    groups:[{id:'route',arcs:['ax'],threshold:.7}],
    visits:20,
  };
  const short=frontier(p,readRules(),req);
  a.deepEqual(short.groups[0].below,['late']);
  a.deepEqual(short.groups[0].unresolved,['regular']);
  a.equal(short.used,20);
  const chosen=selection(p,readRules(),{plans:{...req,visits:1000},
    constraints:[{group:'route',kind:'at-least',value:.7}]});
  a.equal(chosen.status,'computed');
  a.deepEqual(chosen.pareto,['regular']);
  a.equal(chosen.outcomes[0].state,'outside');
  a.equal(chosen.outcomes[1].state,'admitted');
});

test('批内预算和参数变更比较都保留明确约束', () => {
  const p=example();
  const x=schedule({visits:20,jobs:[
    {id:'second',priority:0,problem:p},{id:'first',priority:1,problem:p},
  ]});
  a.equal(x.spent,20);
  a.equal(x.remaining,0);
  a.equal(x.results[0].status,'converged');
  a.equal(x.results[1].status,'deferred');
  const aPlan=solve(p,readRules());
  const bPlan=solve(reweight(p,[1,0]),readRules());
  if (aPlan.state!=='feasible'||bPlan.state!=='feasible') throw new Error('缺少可行结果');
  const response=difference(aPlan.report,bPlan.report,.0001);
  a.equal(response.comparable,4);
  close(response.retainedMassDelta,0);
  a.ok(response.largest>.1);
  const z=solve(triple(),readRules());
  if (z.state!=='feasible') throw new Error('缺少可行结果');
  a.equal(difference(aPlan.report,z.report,0).added,1);
});
