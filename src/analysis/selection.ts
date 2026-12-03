
import {frontier} from './frontier.js';
import {distinct,id,list,need,oneOf,quantity,record,sum} from '../domain/validate.js';
import type {Problem,SolveRules} from '../domain/problem.js';

interface Constraint {
  group:string;
  kind:'at-most'|'at-least';
  value:number;
}

interface Choice {
  candidate:string;
  objective:number|null;
  state:'admitted'|'outside'|'unresolved';
  difference:number[];
  rejected:string[];
}

function limits(raw:unknown,known:Set<string>):Constraint[] {
  return distinct(list(raw,1,100,'方案约束',input=>{
    const d=record(input,['group','kind','value'],[],'方案约束');
    const group=id(d.group,'范围');
    need(known.has(group),'方案约束引用了未知范围');
    return {
      group,
      kind:oneOf(d.kind,['at-most','at-least'],'约束方向'),
      value:quantity(d.value,0,1e9,'约束值'),
    };
  }),c=>c.group+':'+c.kind,'方案约束');
}

function depth(choices:Choice[],tolerance:number) {
  const better=(a:Choice,b:Choice,axis:number)=>
    a.difference[axis]>b.difference[axis]+tolerance;
  const dominates=(a:Choice,b:Choice)=>
    !b.difference.some((_,i)=>better(b,a,i)) &&
    a.difference.some((_,i)=>better(a,b,i));
  return choices.map(choice=>{
    const dominatedBy=choices.filter(other=>dominates(other,choice));
    return {name:choice.candidate,dominatedBy:dominatedBy.map(c=>c.candidate),
      totalHeadroom:sum(choice.difference)};
  });
}

export function selection(problem:Problem,rules:SolveRules,raw:unknown) {
  const req=record(raw,['plans','constraints'],['tolerance'],'方案筛选');
  const d=frontier(problem,rules,req.plans);
  const tolerance=quantity(req.tolerance??1e-8,0,.01,'比较公差');
  const checks=limits(req.constraints,new Set(d.groups.map(g=>g.id)));
  const result:Choice[]=d.options.map(plan=>{
    if (plan.state!=='available'||plan.objective===null) {
      return {candidate:plan.key,objective:null,state:'unresolved',difference:[],rejected:[]};
    }
    const difference=checks.map(check=>{
      const share=plan.groups[check.group]!;
      return check.kind==='at-most'?check.value-share:share-check.value;
    });
    const rejected=checks.filter((_,i)=>difference[i]<-tolerance).map(c=>c.group+':'+c.kind);
    return {
      candidate:plan.key,objective:plan.objective,state:rejected.length?'outside':'admitted',
      difference,rejected,
    };
  });
  const admitted=result.filter(row=>row.state==='admitted');
  const rankings=depth(admitted,tolerance);
  const frontierNames=rankings.filter(r=>!r.dominatedBy.length).map(r=>r.name);
  const undecided=result.filter(r=>r.state==='unresolved').map(r=>r.candidate);
  return {
    input:d.problem,
    remaining:d.remaining,
    declared:checks,
    status:undecided.length?'partial':'computed',
    outcomes:result,
    pareto:frontierNames,
    comparisons:rankings,
    undecided,
  };
}
