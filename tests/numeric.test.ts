
import {strict as a} from 'node:assert';
import test from 'node:test';
import {readRules,reweight} from '../src/domain/problem.js';
import {balance} from '../src/numeric/balance.js';
import {direction,featureAdjoint,linearRules} from '../src/numeric/adjoint.js';
import {audit} from '../src/numeric/log-audit.js';
import {checkDirection} from '../src/analysis/check-direction.js';
import {trace} from '../src/analysis/trace.js';
import {price} from '../src/analysis/price.js';
import {close,example,forced,kernel,solved} from './support.js';

test('对称分配的准解析答与边际和结构零均相符', () => {
  const {k,b}=solved(forced());
  const v=1/(1+Math.exp(-2));
  a.deepEqual([...k.support.left],[1,1,1]);
  a.deepEqual([...k.support.right],[1,1,1]);
  const flow=b.values!;
  for (const [id,value] of [['ax',v],['ay',1-v],['az',0],['bx',1-v],['by',v],['cz',1]] as const) {
    close(flow[k.problem.arcs.findIndex(e=>e.id===id)],value);
  }
  close(b.objectives!.gap,0);
  close(b.margins!.total,3);
  a.ok(b.progress.length>0);
  a.equal(b.margins!.underflow,0);
  a.equal(b.checkpoint.right.every(v=>v===0),true);
});

test('守恒、实际扫描限额和续算前件一同验证', () => {
  const p=example();
  p.left[0].mass=.7;
  p.left[1].mass=1.3;
  const k=kernel(p);
  const absent=balance(k,readRules({visits:0}));
  a.equal(absent.status,'budget');
  a.equal(absent.values,null);
  a.equal(absent.visits,0);
  const short=balance(k,readRules({sweeps:1,visits:20}));
  a.equal(short.status,'budget');
  a.equal(short.checkpoint.sweeps,1);
  a.equal(short.visits,20);
  const long=balance(k,readRules({tolerance:1e-10}),short.checkpoint);
  a.equal(long.status,'converged');
  a.ok(long.checkpoint.sweeps>short.checkpoint.sweeps);
  close(long.margins!.left[0],.7);
  close(long.margins!.right[0],1);
  a.throws(()=>balance(kernel(reweight(p,[1,0])),readRules(),short.checkpoint),/前件不同/);
  const copied=structuredClone(short.checkpoint);
  copied.left[0]++;
  a.throws(()=>balance(k,readRules(),copied),/检查点内容/);
});

test('支撑内部方向的行列和为零，成本的公共分量没有梯度', () => {
  const {k,b}=solved();
  const d=direction(k,b,[1,0,0,1]);
  const q=1/(1+Math.exp(-2));
  a.equal(d.status,'checked');
  close(d.values![0],-q*(1-q));
  close(d.values![1],q*(1-q));
  close(d.values![2],q*(1-q));
  close(d.values![3],-q*(1-q));
  a.ok(d.massResidual!<1e-8);
  const g=featureAdjoint(k,b,[1,-1,2,3]);
  close(g.features![1],0);
  a.equal(g.status,'checked');
  const no=direction(k,b,[1,0,0,1],linearRules({visits:0}));
  a.equal(no.status,'unavailable');
  a.equal(no.values,null);
  a.equal(no.visits,0);
});

test('中心差分和转置在结构零和独立分量中都与解析求解吻合', () => {
  const p=forced();
  const measured=checkDirection(p,{costDirection:[1,0,-4,.4,0,.8],
    seed:[1,-2,4,2,.5,-1],step:0.0002,solve:{tolerance:1e-11}});
  a.equal(measured.status,'computed');
  a.ok(measured.error!<1e-6);
  a.ok(measured.transposeError!<1e-8);
  close(measured.direction![2],0);
  close(measured.direction![5],0);
});

test('实数下溢与结构零分开，不发出错误的可训练方向', () => {
  const p=example();
  p.temperature=.05;
  p.arcs[1].base=500;
  p.arcs[2].base=500;
  const {k,b}=solved(p);
  a.equal(k.support.excluded.length,0);
  a.equal(b.margins?.underflow,2);
  a.throws(()=>direction(k,b,[1,0,0,1]),/下溢/);
  const result=audit(k,b,readRules());
  a.equal(result.allowedForDerivative,false);
  a.equal(result.reopens,true);
  a.equal(result.blocks[0].arcs,4);
});

test('熵解的运输代价差、温度梯度和单独重算的温度趋势都可核对', () => {
  const p=example();
  const result=price(p,readRules(),{});
  a.equal(result.state,'checked');
  if ('thermal' in result && result.thermal) {
    a.ok(result.extraTransport!>0);
    a.ok(result.thermal.costResponse!>0);
    const lower=trace(p,readRules(),{low:.9999,high:1.0001,points:2});
    const [start,end]=lower.history;
    a.ok(start.valid&&end.valid);
    close(result.thermal.costResponse!, (end.cost!-start.cost!)/.0002, 1e-6);
    a.ok(end.uncertainty!>start.uncertainty!);
  }
});
