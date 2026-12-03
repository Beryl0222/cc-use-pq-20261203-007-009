
import {integer, maximum, need, quantity, record, sum, vector, dot} from '../domain/validate.js';
import type {Kernel} from '../support/prepare.js';
import type {Balance} from './balance.js';

export interface LinearRules {
  iterations: number;
  tolerance: number;
  visits: number;
}

export function linearRules(raw: unknown = {}): LinearRules {
  const d = record(raw,[],['iterations','tolerance','visits'],'方向选项');
  return {
    iterations:integer(d.iterations ?? 500,1,4000,'线性迭代次数'),
    tolerance:quantity(d.tolerance ?? 1e-9,1e-12,1e-4,'方向相对误差'),
    visits:integer(d.visits ?? 40_000_000,0,300_000_000,'方向访问限额'),
  };
}

interface Workspace {
  rightOffset: number;
  diagonal: Float64Array;
  fixed: Uint8Array;
  b: Float64Array;
  edges: {i:number;j:number;edge:number;weight:number}[];
  rhs: number;
}

function system(kernel: Kernel, output: Balance, seed: number[]): Workspace {
  need(output.status === 'converged' && output.values && output.margins, '未收敛，不能计算可用方向');
  need(output.margins.underflow === 0, '可行的活跃边已下溢，无法保证方向');
  const support = kernel.support;
  const rightOffset = support.left.length;
  const size = rightOffset + support.right.length;
  const fixed = new Uint8Array(size);
  for (const c of support.components) fixed[rightOffset+c.right[0]] = 1;
  const diagonal = new Float64Array(size);
  const b = new Float64Array(size);
  const values = output.values;
  const edges = support.active.map(item => {
    const i=item.from,j=rightOffset+item.to,edge=item.original;
    const weight=values[edge];
    diagonal[i]+=weight;
    diagonal[j]+=weight;
    b[i]+=weight*seed[edge];
    b[j]-=weight*seed[edge];
    return {i,j,edge,weight};
  });
  for (let k=0;k<size;k++) {
    if (diagonal[k]===0 || fixed[k]) {
      b[k]=0;
      diagonal[k]=1;
      fixed[k]=1;
    }
  }
  return {rightOffset,diagonal,fixed,b,edges,rhs:maximum(b)};
}

function operator(w: Workspace,x: Float64Array,y: Float64Array) {
  y.fill(0);
  for (const {i,j,weight} of w.edges) {
    const q=weight*(x[i]-x[j]);
    y[i]+=q;
    y[j]-=q;
  }
  for (let k=0;k<y.length;k++) if (w.fixed[k]) y[k]=0;
}

function cutCost(w: Workspace): number {
  return w.edges.length;
}

function conjugate(w: Workspace, rules:LinearRules) {
  const x=new Float64Array(w.b.length);
  const r=w.b.slice();
  const z=r.map((v,k)=>v/w.diagonal[k]);
  const d=z.slice();
  const next=new Float64Array(r.length);
  let inner=dot(r,z);
  let iteration=0;
  let visits=0;
  const threshold=rules.tolerance*Math.max(w.rhs,1e-12);
  let elapsed=maximum(r);
  let reason:'residual'|'numeric'|'budget'='budget';
  while (elapsed>threshold && iteration<rules.iterations && visits+cutCost(w)<=rules.visits) {
    operator(w,d,next);
    visits+=cutCost(w);
    const denominator=dot(d,next);
    if (!(denominator>0) || !Number.isFinite(denominator) || !Number.isFinite(inner)) {
      reason='numeric';
      break;
    }
    const scale=inner/denominator;
    for (let k=0;k<r.length;k++) {
      x[k]+=scale*d[k];
      r[k]-=scale*next[k];
      z[k]=r[k]/w.diagonal[k];
    }
    elapsed=maximum(r);
    iteration++;
    if (elapsed<=threshold) break;
    const updated=dot(r,z);
    const ratio=updated/inner;
    for (let k=0;k<d.length;k++) d[k]=z[k]+ratio*d[k];
    inner=updated;
  }
  if (visits+cutCost(w)<=rules.visits) {
    operator(w,x,next);
    visits+=cutCost(w);
    elapsed=maximum(next.map((v,k)=>v-w.b[k]));
    if (elapsed<=threshold) reason='residual';
  }
  return {x,elapsed,iteration,visits,reason};
}

export interface Derivative {
  status: 'checked' | 'unavailable';
  reason: string;
  values: Float64Array | null;
  residual: number;
  massResidual: number | null;
  iterations: number;
  visits: number;
}

export function direction(kernel: Kernel,output: Balance,raw: unknown,rules=linearRules()):Derivative {
  const edgeCount=kernel.problem.arcs.length;
  const seed=vector(raw,edgeCount,-1e6,1e6,'连接方向');
  const edges=kernel.support.active.length;
  if (4*edges>rules.visits) {
    return {status:'unavailable',reason:'budget',values:null,residual:0,massResidual:null,iterations:0,visits:0};
  }
  const w=system(kernel,output,seed);
  const run=conjugate(w,{...rules,visits:rules.visits-2*edges});
  const base={residual:run.elapsed,iterations:run.iteration,visits:run.visits+w.edges.length};
  if (run.reason !== 'residual' || base.visits+w.edges.length>rules.visits) {
    return {...base,status:'unavailable',reason:run.reason,values:null,massResidual:null};
  }
  const answer=new Float64Array(edgeCount);
  const effect=new Float64Array(w.b.length);
  const t=kernel.problem.temperature;
  for (const {i,j,edge,weight} of w.edges) {
    const val=-weight*(seed[edge]-(run.x[i]-run.x[j]))/t;
    answer[edge]=val;
    effect[i]+=val;
    effect[j]-=val;
  }
  const massResidual=maximum(effect);
  const roundoff=Number.EPSILON*maximum(answer)*16;
  const allowance=(run.elapsed+roundoff)*Math.max(2,w.b.length)/t;
  const common={...base,visits:base.visits+w.edges.length,massResidual};
  if (!Number.isFinite(massResidual) || massResidual>Math.max(1e-10,allowance)) {
    return {...common,status:'unavailable',reason:'margin',values:null};
  }
  return {...common,status:'checked',reason:'residual',values:answer};
}

export function featureAdjoint(kernel: Kernel,output: Balance,seed: unknown,rules=linearRules()) {
  // The constrained Jacobian for cost is symmetric.
  const d=direction(kernel,output,seed,rules);
  const values=d.values;
  const features=values ? kernel.problem.features.map((_,k) =>
    sum(values.map((v,i)=>v*kernel.problem.arcs[i].feature[k]))) : null;
  return {...d,features};
}
