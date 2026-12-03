
import {digest} from '../artifact/canonical.js';
import {costs, type Problem} from '../domain/problem.js';
import {activeSupport, type ActiveSupport, type Stop} from './active.js';

export interface Kernel {
  problem: Problem;
  inputHash: string;
  supportHash: string;
  support: ActiveSupport;
  cost: Float64Array;
  logWeight: Float64Array;
  logLeft: Float64Array;
  logRight: Float64Array;
}

export type Prepared = {state:'feasible';kernel:Kernel} | {state:'infeasible';stop:Stop;inputHash:string};

export function prepare(problem: Problem): Prepared {
  const inputHash = digest(problem);
  const support = activeSupport(problem);
  if (support.state === 'infeasible') return {...support,inputHash};
  const cost = costs(problem);
  return {
    state:'feasible',
    kernel:{
      problem,
      inputHash,
      supportHash:digest({
        left:problem.left,
        right:problem.right,
        active:support.active.map(e => problem.arcs[e.original].id),
      }),
      support,
      cost,
      logWeight:Float64Array.from(support.active,e => -cost[e.original]/problem.temperature),
      logLeft:Float64Array.from(support.left,m => m > 0 ? Math.log(m) : 0),
      logRight:Float64Array.from(support.right,m => m > 0 ? Math.log(m) : 0),
    },
  };
}
