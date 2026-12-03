
import {readProblem,readRules,type Problem,type SolveRules} from '../domain/problem.js';
import {need,record} from '../domain/validate.js';
import {distribution} from '../analysis/metrics.js';
import {balance,type Balance} from '../numeric/balance.js';
import {prepare,type Kernel} from '../support/prepare.js';
import type {Stop} from '../support/active.js';
import {digest,hashField} from './canonical.js';

export type Run = {state:'feasible';kernel:Kernel;output:Balance;report:ReturnType<typeof distribution>} |
  {state:'infeasible';inputHash:string;stop:Stop};

export function solve(problem:Problem,rules:SolveRules,checkpoint?:unknown):Run {
  const setup=prepare(problem);
  if (setup.state==='infeasible') {
    need(checkpoint===undefined,'不可行问题不能续算');
    return setup;
  }
  const {kernel}=setup;
  const output=balance(kernel,rules,checkpoint);
  const report=distribution(kernel,output);
  return {state:'feasible',kernel,output,report};
}

function output(result: Run) {
  if (result.state === 'infeasible') return result;
  return {state:result.state,report:result.report,checkpoint:result.output.checkpoint};
}

export function seal(problem:Problem,rules:SolveRules,checkpoint?:unknown) {
  const result=solve(problem,rules,checkpoint);
  const body={schema:1,problem,rules,previous:checkpoint??null,result:output(result)};
  return {...body,digest:digest(body)};
}

export function replay(raw:unknown) {
  const data=record(raw,['schema','problem','rules','previous','result','digest'],[],'留存制品');
  const {digest:stamp,...body}=data;
  need(data.schema===1 && digest(body)===hashField(stamp,'制品'),'制品摘要错误');
  const p=readProblem(data.problem);
  const s=readRules(data.rules);
  const checked=seal(p,s,data.previous??undefined);
  const fields=(['problem','rules','previous','result'] as const).filter(k=>digest(data[k])!==digest(checked[k]));
  return {
    equal: fields.length===0 && checked.digest===stamp,
    changes:fields,
    expected:checked.digest,
    actual:stamp,
    state:checked.result.state,
  };
}

export function fromArtifact(raw:unknown): {problem:Problem; report:ReturnType<typeof distribution>} {
  const r=replay(raw);
  need(r.equal&&r.state==='feasible','需要通过重算的可行制品');
  const d=raw as {problem:unknown;result:{report:ReturnType<typeof distribution>}};
  return {problem:readProblem(d.problem),report:d.result.report};
}
