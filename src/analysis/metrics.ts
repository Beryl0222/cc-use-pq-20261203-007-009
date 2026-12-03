
import {compareId, maximum, need, sum} from '../domain/validate.js';
import type {Kernel} from '../support/prepare.js';
import {degreeSummary} from '../support/active.js';
import type {Balance} from '../numeric/balance.js';

interface RouteGroup {
  fromGroup: string;
  toGroup: string;
  allowed: number;
  active: number;
  flow: number | null;
  transportCost: number | null;
  strongest: {id:string;flow:number} | null;
}

function groupRows(kernel: Kernel, result: Balance): RouteGroup[] {
  const {problem,support} = kernel;
  const left = new Map(problem.left.map(v=>[v.id,v.group]));
  const right = new Map(problem.right.map(v=>[v.id,v.group]));
  const present=new Set(support.active.map(e=>e.original));
  const groups=new Map<string,RouteGroup>();
  for (const [i,edge] of problem.arcs.entries()) {
    const fromGroup=left.get(edge.from)!;
    const toGroup=right.get(edge.to)!;
    const k=fromGroup+':'+toGroup;
    let row=groups.get(k);
    if (!row) {
      row={fromGroup,toGroup,allowed:0,active:0,flow:result.values?0:null,
        transportCost:result.values?0:null,strongest:null};
      groups.set(k,row);
    }
    row.allowed++;
    if (present.has(i)) row.active++;
    if (result.values && row.flow!==null && row.transportCost!==null) {
      const flow=result.values[i];
      row.flow+=flow;
      row.transportCost+=flow*kernel.cost[i];
      if (flow>0 && (!row.strongest || flow>row.strongest.flow)) row.strongest={id:edge.id,flow};
    }
  }
  return [...groups.values()].sort((a,b)=>compareId(a.fromGroup,b.fromGroup)||compareId(a.toGroup,b.toGroup));
}

function nodes(kernel: Kernel, output: Balance, side: 'left'|'right') {
  const actual=output.margins?.[side];
  const target=kernel.problem[side];
  const index=kernel.support[side==='left'?'rows':'columns'];
  return target.map((node,i)=>({
    id:node.id,group:node.group,requested:node.mass,received:actual?.[i]??null,
    residual:actual?actual[i]-node.mass:null,activeDegree:index[i].length,
  }));
}

export function distribution(kernel: Kernel,output: Balance) {
  const {problem,support}=kernel;
  const active=new Set(support.active.map(e=>e.original));
  const excluded=new Map(support.excluded.map(e=>[e.id,e.cause]));
  return {
    inputHash:kernel.inputHash,
    supportHash:kernel.supportHash,
    status:output.status,
    progress:output.progress,
    checks:{
      residual:output.margins?.relative ?? null,
      absolute:output.margins?.absolute ?? null,
      underflow:output.margins?.underflow ?? null,
      targetMass:support.total,
      accountedMass:output.margins?.total ?? null,
    },
    support:degreeSummary(support),
    objectives:output.objectives,
    visits:output.visits,
    sweeps:output.checkpoint.sweeps,
    left:nodes(kernel,output,'left'),
    right:nodes(kernel,output,'right'),
    groups:groupRows(kernel,output),
    arcs:problem.arcs.map((edge,i)=>({
      id:edge.id,from:edge.from,to:edge.to,active:active.has(i),reason:excluded.get(edge.id)??null,
      cost:kernel.cost[i],flow:output.values?.[i]??null,
    })),
  };
}

type Result = ReturnType<typeof distribution>;

export function difference(a: Result,b: Result,threshold:number) {
  need(a.status==='converged'&&b.status==='converged','比较需要两个收敛结果');
  const before=new Map(a.arcs.map(e=>[e.id,e]));
  const after=new Map(b.arcs.map(e=>[e.id,e]));
  const all=[...new Set([...before.keys(),...after.keys()])].sort(compareId);
  const rows=all.map(id=>{
    const left=before.get(id);
    const right=after.get(id);
    const from=left?.flow ?? 0;
    const to=right?.flow ?? 0;
    const compatible=left!==undefined&&right!==undefined&&left.from===right.from&&left.to===right.to;
    return {id,kind:!left?'added':!right?'removed':compatible?'same-route':'changed-route',
      previous:from,current:to,difference:compatible?to-from:null,
      previousActive:left?.active ?? null,currentActive:right?.active ?? null};
  });
  const shared=rows.filter(r=>r.difference!==null);
  const changed=shared.filter(r=>Math.abs(r.difference!)>=threshold);
  return {
    before:a.inputHash,after:b.inputHash,
    removed:rows.filter(r=>r.kind==='removed').length,
    added:rows.filter(r=>r.kind==='added').length,
    changedRoute:rows.filter(r=>r.kind==='changed-route').length,
    comparable:shared.length,
    largest:maximum(shared.map(r=>r.difference!)),
    transferred:sum(changed.map(r=>Math.abs(r.difference!))),
    objectiveDelta:b.objectives!.regularized-a.objectives!.regularized,
    retainedMassDelta:b.checks.accountedMass!-a.checks.accountedMass!,
    arcs:rows,
  };
}
