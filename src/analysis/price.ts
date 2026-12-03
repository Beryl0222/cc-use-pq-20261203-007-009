
import {integer,maximum,need,record,sum} from '../domain/validate.js';
import type {Problem,SolveRules} from '../domain/problem.js';
import {solve} from '../artifact/run.js';
import {minimumCost} from '../support/minimum.js';
import {direction,linearRules} from '../numeric/adjoint.js';

export function price(problem:Problem,config:SolveRules,raw:unknown) {
  const args=record(raw,[],['augmentations','linear'],'熵代价复核');
  const work=integer(args.augmentations??4000,1,30000,'可用增广次数');
  const baseline=minimumCost(problem,work);
  if (!('violation' in baseline)) return baseline;
  const run=solve(problem,config);
  need(run.state==='feasible','数值与可行性结果不一致');
  const {output,kernel}=run;
  const value=output.values;
  if (output.status!=='converged'||!value||output.margins?.underflow) {
    return {state:'unavailable',baseline,rationale:output.margins?.underflow?'underflow':output.status};
  }
  const seed=Array.from(kernel.cost,value=>-value/problem.temperature);
  const gradient=direction(kernel,output,seed,linearRules(args.linear??{}));
  const moves=gradient.values;
  const entropyTransport=output.objectives!.transport;
  return {
    state:baseline.state==='optimal'&&moves?'checked':'partial',
    baseline,
    temperature:problem.temperature,
    transport:entropyTransport,
    extraTransport:baseline.objective===null?null:entropyTransport-baseline.objective,
    certifiedLowerBound:baseline.lowerBound,
    residual:output.margins!.relative,
    thermal:{
      status:gradient.status,
      routeResponses:moves?problem.arcs.map((edge,i)=>({id:edge.id,value:moves[i]})):null,
      costResponse:moves?sum(moves.map((val,i)=>val*kernel.cost[i])):null,
      maximumResponse:moves?maximum(moves):null,
      marginalResponse:gradient.massResidual,
    },
  };
}
