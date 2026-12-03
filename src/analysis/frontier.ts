
import {digest} from '../artifact/canonical.js';
import {reweight, type Problem, type SolveRules} from '../domain/problem.js';
import {distinct,id,integer,list,maximum,need,quantity,record,sum,vector} from '../domain/validate.js';
import {solve} from '../artifact/run.js';

interface Option {
  name:string;
  temperature:number;
  coefficients:number[];
}

interface Measure {
  id:string;
  arcs:string[];
  threshold:number;
}

function readOptions(raw:unknown,p:Problem):Option[] {
  return distinct(list(raw,1,80,'候选设置',entry=>{
    const d=record(entry,['name','temperature','coefficients']);
    const c=vector(d.coefficients,p.features.length,-100,100,'系数');
    return {name:id(d.name,'候选'),temperature:quantity(d.temperature,.05,100,'温度'),coefficients:c};
  }),v=>v.name,'候选');
}

function readGroups(raw:unknown,p:Problem):Measure[] {
  const available=new Set(p.arcs.map(e=>e.id));
  return distinct(list(raw,1,100,'核定范围',entry=>{
    const d=record(entry,['id','arcs','threshold']);
    const arcs=distinct(list(d.arcs,1,30000,'范围连接',v=>id(v,'连接')),v=>v,'连接');
    need(arcs.every(v=>available.has(v)),'范围使用未知连接');
    return {id:id(d.id,'范围'),arcs,threshold:quantity(d.threshold,0,1e9,'门槛')};
  }),v=>v.id,'范围');
}

interface Observation {
  key:string;
  state:'available'|'budget'|'infeasible'|'numeric'|'deferred';
  digest:string;
  visits:number;
  mass:number|null;
  objective:number|null;
  groups:Record<string,number|null>;
  residual:number|null;
}
type Summary = {low:number|null;high:number|null;span:number|null;below:string[];above:string[];unresolved:string[]};

function summaries(group:Measure, rows:Observation[]):Summary {
  const available=rows.filter(r=>r.groups[group.id]!==null);
  const values=available.map(r=>r.groups[group.id]!);
  const low=values.length?Math.min(...values):null;
  const high=values.length?Math.max(...values):null;
  return {
    low,high,span:low===null||high===null?null:high-low,
    below:available.filter(r=>r.groups[group.id]!<group.threshold).map(r=>r.key),
    above:available.filter(r=>r.groups[group.id]!>=group.threshold).map(r=>r.key),
    unresolved:rows.filter(r=>r.groups[group.id]===null).map(r=>r.key),
  };
}

export function frontier(problem:Problem,rules:SolveRules,raw:unknown) {
  const item=record(raw,['options','groups','visits'],[],'参数对照请求');
  const options=readOptions(item.options,problem);
  const groups=readGroups(item.groups,problem);
  const visits=integer(item.visits,0,300_000_000,'总扫描限额');
  const index=new Map(problem.arcs.map((v,i)=>[v.id,i]));
  const ranges=groups.map(g=>g.arcs.map(id=>index.get(id)!));
  const unresolvedGroups=()=>Object.fromEntries(groups.map(g=>[g.id,null]));
  const result:Observation[]=[];
  let remaining=visits;
  for (const option of options) {
    const p={...reweight(problem,option.coefficients),temperature:option.temperature};
    let row: Observation = {
      key:option.name,
      state:'deferred',
      digest:digest(p),
      visits:0,mass:null,objective:null,residual:null,groups:unresolvedGroups(),
    };
    if (remaining>0 || !p.arcs.length) {
      const state=solve(p,{...rules,visits:Math.min(remaining,rules.visits)});
      if (state.state==='infeasible') row={...row,state:'infeasible'};
      else {
        const out=state.output;
        remaining-=out.visits;
        const available=out.status==='converged' && out.values;
        const values=out.values;
        row={
          ...row,
          state:out.status==='converged'?'available':out.status,
          visits:out.visits,
          mass:available?out.margins!.total:null,
          objective:available?out.objectives!.regularized:null,
          groups:available&&values ? Object.fromEntries(groups.map((g,i)=>[g.id,sum(ranges[i].map(j=>values[j]))])) : row.groups,
          residual:out.margins?.relative ?? null,
        };
      }
    }
    result.push(row);
  }
  return {
    problem:digest(problem),
    visits,used:visits-remaining,remaining,
    comparable:result.filter(row=>row.state==='available').length,
    worstResidual:maximum(result.flatMap(row=>row.residual===null?[]:[row.residual])),
    options:result,
    groups:groups.map(g=>({id:g.id,threshold:g.threshold,...summaries(g,result)})),
  };
}
