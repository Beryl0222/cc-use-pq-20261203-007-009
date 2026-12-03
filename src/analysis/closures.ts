
import type {Arc,Problem,SolveRules} from '../domain/problem.js';
import {compareId,distinct,id,list,need,record,sum} from '../domain/validate.js';
import {solve} from '../artifact/run.js';

interface Closure {
  name:string;
  arcs:string[];
}

function requests(problem:Problem,raw:unknown):Closure[] {
  const d=record(raw,['closures'],[],'连接限制');
  const available=new Set(problem.arcs.map(a=>a.id));
  return distinct(list(d.closures,1,24,'限制组',v=>{
    const row=record(v,['name','arcs'],[],'限制组');
    const arcs=distinct(list(row.arcs,1,1000,'停用边',a=>id(a,'连接')),x=>x,'连接');
    need(arcs.every(value=>available.has(value)),'停用边未登记');
    return {name:id(row.name,'限制组'),arcs};
  }),x=>x.name,'限制组');
}

function groupKey(
  edge:Arc,left:Map<string,string>,right:Map<string,string>,
) {
  return left.get(edge.from)+':'+right.get(edge.to);
}

export function closures(problem:Problem,rules:SolveRules,raw:unknown) {
  const cases=requests(problem,raw);
  const origin=solve(problem,rules);
  if (origin.state==='infeasible') return origin;
  if (origin.output.status!=='converged'||!origin.output.values) {
    return {state:'unavailable',source:origin.kernel.inputHash,cause:origin.output.status,attempted:[]};
  }
  const values=origin.output.values;
  const l=new Map(problem.left.map(n=>[n.id,n.group]));
  const r=new Map(problem.right.map(n=>[n.id,n.group]));
  const names=problem.arcs.map(a=>groupKey(a,l,r));
  const groupIds=[...new Set(names)].sort(compareId);
  const rows=cases.map(item=>{
    const closed=new Set(item.arcs);
    const active=problem.arcs.filter(arc=>!closed.has(arc.id));
    const retired=sum(values.filter((_,i)=>closed.has(problem.arcs[i].id)));
    const result=solve({...problem,arcs:active},rules);
    if (result.state==='infeasible') return {
      name:item.name,state:'infeasible',retired,disabled:item.arcs,source:result.inputHash,obstruction:result.stop,
    };
    const out=result.output;
    if (out.status!=='converged'||!out.values) return {
      name:item.name,state:out.status,retired,disabled:item.arcs,source:result.kernel.inputHash,
      residual:out.margins?.relative??null,
    };
    const seen=new Map(active.map((arc,i)=>[arc.id,out.values![i]]));
    const groups=groupIds.map(group=>{
      let first=0;
      let after=0;
      for (const [i,arc] of problem.arcs.entries()) {
        if (names[i]===group) {
          first+=values[i];
          after+=seen.get(arc.id)??0;
        }
      }
      return {group,before:first,after,difference:after-first};
    });
    return {
      name:item.name,state:'converged',retired,disabled:item.arcs,source:result.kernel.inputHash,groups,
      deltaCost:out.objectives!.transport-origin.output.objectives!.transport,
      plan:origin.report.arcs.map(a=>({id:a.id,before:a.flow,after:seen.get(a.id)??0,disabled:closed.has(a.id)})),
    };
  });
  return {state:'compared',source:origin.kernel.inputHash,attempted:rows};
}
