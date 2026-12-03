
import {maximum,need,sum} from '../domain/validate.js';
import type {Kernel} from '../support/prepare.js';
import {balance,type Balance} from './balance.js';
import type {SolveRules} from '../domain/problem.js';

interface Block {
  index:number;
  leftCount:number;
  rightCount:number;
  arcs:number;
  target:number;
  transported:number|null;
  normalizer:number|null;
  work:number;
  absoluteResidual:number|null;
  potentialSpread:number|null;
}

function share(values: number[],total:number):number|null {
  return total===0?null:sum(values)/total;
}

export function audit(kernel:Kernel,result:Balance,rules:SolveRules) {
  const {left,right,active,excluded,components}=kernel.support;
  const marg=result.margins;
  const numbers=result.values;
  const blocks:Block[]=components.map((c,i)=>{
    const target=sum(c.left.map(j=>left[j]));
    const vals=numbers?c.arcs.map(j=>numbers[active[j].original]):null;
    const spread=[
      ...c.left.map(j=>result.checkpoint.left[j]),
      ...c.right.map(j=>result.checkpoint.right[j]),
    ];
    const error=marg?maximum([
      ...c.left.map(j=>left[j]-marg.left[j]),...c.right.map(j=>right[j]-marg.right[j]),
    ]):null;
    return {
      index:i+1,leftCount:c.left.length,rightCount:c.right.length,arcs:c.arcs.length,target,
      transported:vals?sum(vals):null,normalizer:vals?share(vals,target):null,
      work:c.arcs.length*result.checkpoint.sweeps,
      absoluteResidual:error,
      potentialSpread:spread.length?Math.max(...spread)-Math.min(...spread):null,
    };
  });
  const global=marg?Math.abs(marg.total-sum(left)):null;
  const quantities={
    feasibleComponents:blocks.length,
    forcedZeros:excluded.filter(e=>e.cause==='forced-zero').length,
    absentMargins:excluded.filter(e=>e.cause==='zero-margin').length,
    positiveLeft:kernel.problem.left.filter(v=>v.mass>0).length,
    positiveRight:kernel.problem.right.filter(v=>v.mass>0).length,
    totalDifference:sum(left)-sum(right),
  };
  const evidence: {id:string;pass:boolean|null;observed:number|null;limit:number|null}[]=[];
  const add=(id:string,observed:number|null,limit:number|null)=>{
    evidence.push({id,pass:observed===null||limit===null?null:observed<=limit,observed,limit});
  };
  add('relative-marginal',marg?.relative??null,rules.tolerance);
  add('observed-total-deviation',global,rules.tolerance*Math.max(1,kernel.support.total));
  const indices=new Map(kernel.problem.arcs.map((a,i)=>[a.id,i]));
  add('structural-leakage',numbers?maximum(excluded.map(e=>numbers[indices.get(e.id)!])):null,0);
  add('edge-budget',result.visits,rules.visits);
  add('support-underflow',marg?.underflow??null,0);
  const replay=balance(kernel,{...rules,sweeps:0,visits:Math.max(0,active.length)}, result.checkpoint);
  const consistent=Boolean(replay.values&&numbers&&Array.from(replay.values).every((x,i)=>x===numbers[i]));
  const waiver=marg===null?'no-numerical-snapshot':result.status==='converged'?'none':'not-converged';
  need(!numbers || consistent,'保存的势无法恢复同一分配向量');
  return {
    inputHash:kernel.inputHash,supportHash:kernel.supportHash,waiver,
    allowedForDerivative:waiver==='none'&&evidence.every(e=>e.pass===true),
    reopens:consistent,evidence,quantities,blocks,
  };
}
