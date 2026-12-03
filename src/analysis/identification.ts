
import type {Problem,SolveRules} from '../domain/problem.js';
import {maximum,need,quantity,record,sum} from '../domain/validate.js';
import {prepare} from '../support/prepare.js';
import {balance} from '../numeric/balance.js';
import {direction,linearRules} from '../numeric/adjoint.js';
import {gramSpectrum} from '../numeric/spectrum.js';
import {probes} from './observations.js';

export function identification(problem:Problem,rules:SolveRules,raw:unknown) {
  const req=record(raw,['probes'],['linear','rankTolerance','maximumEntries'],'辨识请求');
  const measures=probes(problem,req.probes);
  const options=linearRules(req.linear??{});
  const rankTolerance=quantity(req.rankTolerance??1e-6,1e-12,.1,'秩阈值');
  const max=quantity(req.maximumEntries??20000,1,200000,'雅可比条目上限');
  const available=measures.filter(p=>p.measured!==null);
  need(problem.features.length>0&&problem.features.length*available.length<=max,'可比较辨识矩阵超出范围');
  const initial=prepare(problem);
  if (initial.state==='infeasible') return initial;
  const k=initial.kernel;
  const result=balance(k,rules);
  if (result.status!=='converged') return {
    state:'unavailable',cause:result.status,source:k.inputHash,rank:null,rows:[],
  };
  const offsets=new Map(problem.arcs.map((v,i)=>[v.id,i]));
  const observed=available.map(p=>p.arcs.map(id=>offsets.get(id)!));
  const jacobian=available.map(()=>new Array<number>(problem.features.length).fill(0));
  const diagnostics:{feature:string;residual:number|null;visits:number;status:string}[]=[];
  if (result.margins?.underflow) return {
    state:'unavailable',cause:'support-underflow',source:k.inputHash,rank:null,rows:[],
  };
  for (const [j,name] of problem.features.entries()) {
    const moved=direction(k,result,problem.arcs.map(e=>e.feature[j]),options);
    diagnostics.push({feature:name,residual:moved.massResidual,visits:moved.visits,status:moved.status});
    if (!moved.values) {
      return {state:'unavailable',cause:moved.reason,source:k.inputHash,rank:null,rows:[],diagnostics};
    }
    const values=moved.values;
    for (const [i,group] of observed.entries()) {
      jacobian[i][j]=sum(group.map(e=>values[e]))/Math.sqrt(available[i].variance);
    }
  }
  const decomposition=gramSpectrum(jacobian,problem.features.length,rankTolerance);
  return {
    state:decomposition.settled?'checked':'unavailable',
    source:k.inputHash,
    features:problem.features,
    rows:available.map((p,i)=>({name:p.name,derivative:jacobian[i],scale:Math.sqrt(p.variance)})),
    excluded:measures.filter(p=>p.measured===null).map(p=>p.name),
    rank:decomposition.rank,
    decomposition,
    maximumResidual:maximum(diagnostics.map(a=>a.residual??0)),
    diagnostics,
  };
}
