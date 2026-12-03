
import {readRules, type Problem} from '../domain/problem.js';
import {maximum, need, quantity, record, vector} from '../domain/validate.js';
import {balance} from '../numeric/balance.js';
import {direction, featureAdjoint, linearRules} from '../numeric/adjoint.js';
import {prepare} from '../support/prepare.js';

export function checkDirection(problem: Problem, raw: unknown) {
  const d=record(raw,['costDirection'],['seed','step','solve','linear'],'方向校验');
  const n=problem.arcs.length;
  const offsets=vector(d.costDirection,n,-100,100,'代价方向');
  const seed=d.seed===undefined?offsets:vector(d.seed,n,-100,100,'目标权重');
  const step=quantity(d.step??1e-4,1e-7,.05,'差分幅度');
  const solve=readRules(d.solve??{});
  const settings=linearRules(d.linear??{});
  const source=prepare(problem);
  need(source.state==='feasible','原问题边际不可行');
  const r=balance(source.kernel,solve);
  if (!r.values||r.status!=='converged') return {status:'base-unavailable',inputHash:source.kernel.inputHash};
  const tangent=direction(source.kernel,r,offsets,settings);
  const adjoint=featureAdjoint(source.kernel,r,seed,settings);
  const sample=(sign:1|-1)=>{
    const moved={...problem,arcs:problem.arcs.map((edge,i)=>({...edge,base:edge.base+sign*step*offsets[i]}))};
    const p=prepare(moved);
    need(p.state==='feasible'&&p.kernel.supportHash===source.kernel.supportHash,'比较方向改变了结构支撑');
    return balance(p.kernel,solve);
  };
  if (!tangent.values||!adjoint.values) return {status:'linear-unavailable',tangent,adjoint};
  const left=sample(-1),right=sample(1);
  if (left.status!=='converged'||right.status!=='converged'||!left.values||!right.values) {
    return {status:'sample-unavailable',left:left.status,right:right.status,tangent,adjoint};
  }
  const b=right.values;
  const numerical=Array.from(left.values,(x,i)=>(b[i]-x)/(2*step));
  const t=tangent.values;
  const u=adjoint.values;
  return {
    status:'computed',inputHash:source.kernel.inputHash,
    step,
    approximation:numerical,
    direction:t,
    reverse:u,
    feature:adjoint.features,
    error:maximum(numerical.map((val,i)=>val-t[i])),
    transposeError:Math.abs(t.reduce((s,v,i)=>s+v*seed[i],0)-u.reduce((s,v,i)=>s+v*offsets[i],0)),
    margin:tangent.massResidual,
  };
}
