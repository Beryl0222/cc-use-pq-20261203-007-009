
import {compareId,id,list,need,record,sum} from '../domain/validate.js';
import type {Problem} from '../domain/problem.js';
import {Residual} from './flow.js';
import {activeSupport,type ActiveSupport} from './active.js';

type Range = {
  id:string;
  from:string;
  to:string;
  minimum:number;
  maximum:number;
  current:number;
  constrained:boolean;
};

function feasiblePoint(s: ActiveSupport) {
  const rowCount=s.left.length;
  const colCount=s.right.length;
  const origin=rowCount+colCount;
  const target=origin+1;
  const eps=Math.max(1e-12,Number.EPSILON*s.total*8);
  const r=new Residual(target+1,eps);
  for (const [i,amount] of s.left.entries()) r.add(origin,i,amount);
  for (const [i,amount] of s.right.entries()) r.add(rowCount+i,target,amount);
  const all=s.active.map(e=>r.add(e.from,rowCount+e.to,s.total+1));
  const goal=sum(s.left);
  need(goal-r.solve(origin,target,goal)<=eps,'无法从活动支撑重建可行流');
  return {values:Float64Array.from(all,e=>r.sent(e)),eps};
}

function change(
  support: ActiveSupport,
  baseline: Float64Array,
  index: number,
  mode: 'increase'|'decrease',
  epsilon: number,
) {
  const n=support.left.length;
  const r=new Residual(n+support.right.length,epsilon);
  const edge=support.active[index];
  const left=edge.from;
  const right=n+edge.to;
  for (const [i,e] of support.active.entries()) {
    if (i===index) continue;
    r.add(e.from,n+e.to,support.total+1);
    if (baseline[i]>epsilon) r.add(n+e.to,e.from,baseline[i]);
  }
  const initial=baseline[index];
  const available=Math.min(support.left[edge.from],support.right[edge.to]);
  if (mode==='decrease') return initial-r.solve(left,right,initial);
  return initial+r.solve(right,left,Math.max(0,available-initial));
}

export function massRanges(problem: Problem,raw:unknown) {
  const request=record(raw,['arcs'],[],'可行区间请求');
  const ids=list(request.arcs,1,40,'连接范围',entry=>id(entry,'连接'));
  need(new Set(ids).size===ids.length,'连接范围存在重复');
  const all=new Map(problem.arcs.map((edge,i)=>[edge.id,{edge,i}]));
  need(ids.every(id=>all.has(id)),'存在未登记的连接');
  const results=activeSupport(problem);
  if (results.state==='infeasible') return results;
  const {eps,values}=feasiblePoint(results);
  const active=new Map(results.active.map((e,i)=>[e.original,i]));
  const row=(key:string):Range=>{
    const {edge,i:original}=all.get(key)!;
    const i=active.get(original);
    if (i===undefined) {
      return {id:key,from:edge.from,to:edge.to,minimum:0,maximum:0,current:0,constrained:true};
    }
    const minimum=Math.max(0,change(results,values,i,'decrease',eps));
    const maximum=change(results,values,i,'increase',eps);
    return {
      id:key,from:edge.from,to:edge.to,
      minimum,maximum,current:values[i],constrained:maximum-minimum<=eps,
    };
  };
  return {
    state:'feasible',
    total:results.total,
    arcs:ids.sort(compareId).map(row),
    scope:'each-arc-separately',
  };
}
