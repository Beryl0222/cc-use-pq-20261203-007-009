
import {integer,maximum,need,quantity,record,sum} from '../domain/validate.js';
import type {Problem,SolveRules} from '../domain/problem.js';
import {solve} from '../artifact/run.js';

interface Scenario {temperature:number;result:ReturnType<typeof solve>}
export function trace(problem:Problem,rules:SolveRules,raw:unknown) {
  const d=record(raw,['low','high','points'],[],'温度轨迹');
  const low=quantity(d.low,.05,100,'低温度');
  const high=quantity(d.high,low,100,'高温度');
  const points=integer(d.points,2,20,'采样数');
  need(low<high,'两个温度应不同');
  const runs:Scenario[]=[];
  for (let i=0;i<points;i++) {
    const temperature=low*(high/low)**(i/(points-1));
    runs.push({temperature,result:solve({...problem,temperature},rules)});
  }
  const history=runs.map(({temperature,result})=>{
    if (result.state==='infeasible') return {temperature,valid:false,cost:null,maximum:null,uncertainty:null,shortage:result.stop.shortage};
    const values=result.output.values;
    if (!values||result.output.status!=='converged') {
      return {temperature,valid:false,cost:null,maximum:null,uncertainty:null,shortage:null};
    }
    const total=sum(values);
    return {
      temperature,valid:true,cost:result.output.objectives!.transport,
      maximum:maximum(values)/Math.max(total,1e-12),
      uncertainty:total?sum(values.map(v=>v>0?-(v/total)*Math.log(v/total):0)):0,
      shortage:null,
    };
  });
  const turningPoints=history.flatMap((point,i)=>{
    if (i===0||i===history.length-1||point.cost===null) return [];
    const before=history[i-1].cost,after=history[i+1].cost;
    return before!==null&&after!==null&&((before<point.cost&&after<point.cost)||(before>point.cost&&after>point.cost))
      ? [point.temperature] : [];
  });
  return {problem:problem.name,history,turningPoints};
}
