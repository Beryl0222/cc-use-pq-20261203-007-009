
import {distinct,id,list,need,quantity,record,sum} from '../domain/validate.js';
import type {Problem,SolveRules} from '../domain/problem.js';
import {balance} from '../numeric/balance.js';
import {prepare} from '../support/prepare.js';

export interface Probe {
  name:string;
  arcs:string[];
  measured:number|null;
  variance:number;
}

export function probes(problem:Problem,raw:unknown):Probe[] {
  const known=new Set(problem.arcs.map(e=>e.id));
  return distinct(list(raw,1,200,'业务读数',value=>{
    const d=record(value,['name','arcs','measured','variance'],[],'业务读数');
    const arcs=distinct(list(d.arcs,1,30000,'读数覆盖连接',v=>id(v,'连接')),v=>v,'同一读数');
    need(arcs.every(e=>known.has(e)),'读数涉及未登记连接');
    return {
      name:id(d.name,'读数'),
      arcs,
      measured:d.measured===null?null:quantity(d.measured,0,1e9,'实测量'),
      variance:quantity(d.variance,1e-10,1e12,'读数方差'),
    };
  }),p=>p.name,'读数');
}

function overlap(arcs:string[], weights:Map<string,string[]>) {
  const shared=new Set<string>();
  for (const name of arcs) {
    const tags=weights.get(name)!;
    if (tags.length>1) for (const tag of tags) shared.add(tag);
  }
  return [...shared].sort();
}

export function reportObservations(problem:Problem,rules:SolveRules,raw:unknown) {
  const d=record(raw,['probes'],[],'读数核对');
  const selected=probes(problem,d.probes);
  const base=prepare(problem);
  if (base.state==='infeasible') return base;
  const k=base.kernel;
  const r=balance(k,rules);
  const index=new Map(problem.arcs.map((v,i)=>[v.id,i]));
  const byId=new Map<string,string[]>();
  for (const p of selected) {
    for (const e of p.arcs) {
      const tags=byId.get(e)??[];
      tags.push(p.name);
      byId.set(e,tags);
    }
  }
  const active=new Set(k.support.active.map(e=>e.original));
  const working=r.values;
  const ready=r.status==='converged'&&working;
  const readings=selected.map(p=>{
    const positions=p.arcs.map(e=>index.get(e)!);
    const prediction=ready&&working?sum(positions.map(i=>working[i])):null;
    const mismatch=prediction===null||p.measured===null?null:prediction-p.measured;
    return {
      name:p.name,measured:p.measured,calculated:prediction,
      standardized:mismatch===null?null:mismatch/Math.sqrt(p.variance),
      certainlyZero:positions.every(i=>!active.has(i)),
      sharedWith:overlap(p.arcs,byId).filter(name=>name!==p.name),
      scope:p.arcs,
    };
  });
  const use=readings.filter(v=>v.standardized!==null&&v.sharedWith.length===0);
  return {
    state:r.status,inputHash:k.inputHash,
    readings,
    unsharedRms:use.length?Math.sqrt(sum(use.map(v=>v.standardized!**2))/use.length):null,
    independent:use.length,
    overlapping:readings.filter(v=>v.sharedWith.length>0).length,
  };
}
