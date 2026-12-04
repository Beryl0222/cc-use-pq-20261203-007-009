
import {digest} from '../artifact/canonical.js';
import type {Arc,Problem,SolveRules} from '../domain/problem.js';
import {compareId,distinct,id,list,need,quantity,record,sum,vector} from '../domain/validate.js';
import {solve} from '../artifact/run.js';
import {prepare} from '../support/prepare.js';
import {balance} from '../numeric/balance.js';
import {direction,linearRules,type Derivative} from '../numeric/adjoint.js';
import {Residual} from '../support/flow.js';

interface Member {
  id: string;
  mass: number;
}

export interface Block {
  key: string;
  fromGroup: string;
  toGroup: string;
  groupArc: string;
  left: Member[];
  right: Member[];
  arcIds: string[];
  reachableArcIds: string[];
  forbiddenPairs: {from:string;to:string}[];
  fullSubstitute: boolean;
  costMin: number;
  costMax: number;
  representativeCost: number;
  costSpread: number;
  verdict: 'direct' | 'refine-support' | 'refine-cost';
  reasons: string[];
  capacity: number;
  shortageCut: {sources:string[];destinations:string[];shortage:number} | null;
  fingerprint: string;
  reusable: boolean | null;
}

interface GroupNode {
  id: string;
  mass: number;
  members: Member[];
}

interface WeightRequest {
  fromGroup: string;
  toGroup: string;
  weight: number;
  low: number | null;
  high: number | null;
}

interface DirectionReport {
  state: 'computed' | 'unavailable';
  reason: string | null;
  mapped: {fromGroup:string;toGroup:string;weight:number;arcIds:string[];
    interval:{low:number|null;high:number|null;capacity:number}}[];
  rejected: {fromGroup:string;toGroup:string;weight:number;reason:string}[];
  detailDirection: number[];
  groupResponse: {fromGroup:string;toGroup:string;detailDirection:number}[] | null;
  tangentStatus: Derivative['status'] | null;
  residual: number | null;
}

interface ReuseReport {
  groupingChanged: boolean;
  changedArcs: string[];
  reused: number;
  invalidated: number;
}

export interface Rollup {
  state: 'evaluated' | 'infeasible';
  inputHash: string;
  rollupHash: string;
  costTolerance: number;
  conservation: {
    left: {detail:number;group:number;delta:number};
    right: {detail:number;group:number;delta:number};
    total: {detail:number;group:number;delta:number};
  };
  groupProblem: Problem;
  blocks: Block[];
  plan: {
    status: string;
    flows: {fromGroup:string;toGroup:string;flow:number;groupCost:number;
      capacity:number;fitsCapacity:boolean;verdict:Block['verdict']}[];
  } | null;
  verdict: 'liftable' | 'partial' | 'infeasible';
  direction: DirectionReport | null;
  reuse: ReuseReport | null;
}

interface RollupOptions {
  costTolerance: number;
  previous: unknown;
  changedArcs: string[];
  groupingChanged: boolean;
  weights: WeightRequest[];
  withDirection: boolean;
}

function groupNames(nodes: {group:string}[]): string[] {
  return [...new Set(nodes.map(n => n.group))].sort(compareId);
}

function membersOf(problem: Problem, side: 'left' | 'right', group: string): Member[] {
  return problem[side].filter(n => n.group === group).map(n => ({id:n.id,mass:n.mass}));
}

function groupArcId(lg: string, rg: string, index: number): string {
  const readable = `g-${lg}-${rg}`;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/u.test(readable) ? readable : `g${index}`;
}

function arcCost(problem: Problem, i: number): number {
  const arc = problem.arcs[i];
  return arc.base + sum(arc.feature.map((f,k) => f * problem.coefficients[k]));
}

/**
 * Per-block transportation feasibility on the REAL detail network.
 * Node capacities are the real batch/shift margins, so a block that cannot move
 * its requested volume exposes the hidden forbidden pairs as a shortage cut.
 */
function blockCapacity(problem: Problem, block: Block, total: number): {
  capacity:number; cut:Block['shortageCut'];
} {
  const leftIds = block.left.map(m => m.id);
  const rightIds = block.right.map(m => m.id);
  const n = leftIds.length;
  const source = n + rightIds.length;
  const sink = source + 1;
  const epsilon = Math.max(1e-12, Number.EPSILON * total * 8);
  const net = new Residual(sink + 1, epsilon);
  for (const [i,m] of block.left.entries()) net.add(source, i, m.mass);
  for (const [j,m] of block.right.entries()) net.add(n + j, sink, m.mass);
  const arcIndex = new Map(problem.arcs.map((a,i) => [a.id, i]));
  for (const id of block.arcIds) {
    const arc = problem.arcs[arcIndex.get(id)!];
    const i = leftIds.indexOf(arc.from);
    const j = rightIds.indexOf(arc.to);
    if (i >= 0 && j >= 0) net.add(i, n + j, total + 1);
  }
  const wanted = Math.min(
    sum(block.left.map(m => m.mass)),
    sum(block.right.map(m => m.mass)),
  );
  const moved = net.solve(source, sink, wanted);
  let cut: Block['shortageCut'] = null;
  if (wanted - moved > epsilon) {
    const reached = net.reachable();
    cut = {
      sources: leftIds.filter((_,i) => reached[i]),
      destinations: rightIds.filter((_,j) => !reached[n + j]),
      shortage: wanted - moved,
    };
  }
  return {capacity:moved, cut};
}

function readWeights(raw: unknown): WeightRequest[] {
  if (raw === undefined) return [];
  return list(raw, 1, 200, '组级目标权重', entry => {
    const d = record(entry, ['fromGroup','toGroup','weight'], ['low','high'], '组级权重');
    const low = d.low === undefined ? null : quantity(d.low, 0, 1e9, '有效区间下界');
    const high = d.high === undefined ? null : quantity(d.high, 0, 1e9, '有效区间上界');
    need(low === null || high === null || high >= low, '有效区间上下界颠倒');
    return {
      fromGroup:id(d.fromGroup, '来源组'),
      toGroup:id(d.toGroup, '接续组'),
      weight:quantity(d.weight, -100, 100, '组级权重'),
      low, high,
    };
  });
}

function readOptions(raw: unknown): RollupOptions {
  const d = record(raw, [],
    ['costTolerance','previous','changedArcs','groupingChanged','weights','direction'], '两级批次请求');
  const changedArcs = d.changedArcs === undefined ? [] :
    list(d.changedArcs, 0, 30000, '变更边', v => id(v, '变更边'));
  return {
    costTolerance:quantity(d.costTolerance ?? 0, 0, 1000, '代价差容差'),
    previous:d.previous,
    changedArcs:distinct(changedArcs, v => v, '变更边'),
    groupingChanged:d.groupingChanged === undefined ? false : Boolean(d.groupingChanged),
    weights:readWeights(d.weights),
    withDirection:d.direction === undefined ? false : Boolean(d.direction),
  };
}

function buildBlocks(problem: Problem, costTolerance: number, total: number,
  reachableArc: Set<number>): Block[] {
  const pairExists = new Set(problem.arcs.map(a => a.from + '>' + a.to));
  const index = new Map<string, Block>();
  for (const [arcIndex, arc] of problem.arcs.entries()) {
    const lg = problem.left.find(n => n.id === arc.from)!.group;
    const rg = problem.right.find(n => n.id === arc.to)!.group;
    const key = lg + ':' + rg;
    let block = index.get(key);
    if (!block) {
      block = {
        key, fromGroup:lg, toGroup:rg, groupArc:groupArcId(lg,rg,index.size),
        left:membersOf(problem,'left',lg), right:membersOf(problem,'right',rg),
        arcIds:[], reachableArcIds:[], forbiddenPairs:[], fullSubstitute:false,
        costMin:Infinity, costMax:-Infinity, representativeCost:0, costSpread:0,
        verdict:'direct', reasons:[], capacity:0, shortageCut:null, fingerprint:'', reusable:null,
      };
      index.set(key, block);
    }
    block.arcIds.push(arc.id);
    if (reachableArc.has(arcIndex)) block.reachableArcIds.push(arc.id);
  }
  const blocks = [...index.values()].sort((a,b) =>
    compareId(a.fromGroup,b.fromGroup) || compareId(a.toGroup,b.toGroup));
  for (const block of blocks) {
    const positiveLeft = new Set(block.left.filter(m => m.mass > 0).map(m => m.id));
    const positiveRight = new Set(block.right.filter(m => m.mass > 0).map(m => m.id));
    for (const from of positiveLeft) {
      for (const to of positiveRight) {
        if (!pairExists.has(from + '>' + to)) block.forbiddenPairs.push({from,to});
      }
    }
    block.fullSubstitute = block.forbiddenPairs.length === 0;
    const costs = block.arcIds.map(aid => arcCost(problem, problem.arcs.findIndex(a => a.id === aid)));
    block.costMin = Math.min(...costs);
    block.costMax = Math.max(...costs);
    block.costSpread = block.costMax - block.costMin;
    // The merged group shift is priced at the cheapest realisable member cost;
    // a larger spread means the group cost cannot be promised on the detail.
    block.representativeCost = block.costMin;
    if (!block.fullSubstitute) {
      block.verdict = 'refine-support';
      block.reasons.push('存在隐蔽禁配：' + block.forbiddenPairs.map(p => p.from + '→' + p.to).join('、'));
    } else if (block.costSpread > costTolerance) {
      block.verdict = 'refine-cost';
      block.reasons.push('成员代价差 ' + block.costSpread.toFixed(6) + ' 超过容差 ' + costTolerance);
    } else {
      block.verdict = 'direct';
      block.reasons.push('成员可完全替代且代价一致');
    }
    const flow = blockCapacity(problem, block, total);
    block.capacity = flow.capacity;
    block.shortageCut = flow.cut;
    block.fingerprint = digest({
      fromGroup:block.fromGroup, toGroup:block.toGroup,
      left:block.left, right:block.right,
      arcs:block.arcIds.map(aid => {
        const i = problem.arcs.findIndex(a => a.id === aid);
        const a = problem.arcs[i];
        return {id:a.id,from:a.from,to:a.to,cost:arcCost(problem,i),feature:a.feature};
      }),
      coefficients:problem.coefficients, costTolerance,
    });
  }
  return blocks;
}

function applyReuse(problem: Problem, blocks: Block[], options: RollupOptions): ReuseReport {
  const previous = options.previous as {blocks?:{key:string;fingerprint:string}[]} | null;
  const oldBlocks = new Map((previous?.blocks ?? []).map(b => [b.key, b]));
  const changed = new Set(options.changedArcs);
  let reused = 0;
  let invalidated = 0;
  for (const block of blocks) {
    const old = oldBlocks.get(block.key);
    const touched = block.arcIds.some(aid => changed.has(aid));
    const reusable = !options.groupingChanged && old !== undefined &&
      old.fingerprint === block.fingerprint && !touched;
    block.reusable = reusable;
    if (reusable) reused++; else invalidated++;
  }
  return {
    groupingChanged:options.groupingChanged,
    changedArcs:options.changedArcs, reused, invalidated,
  };
}

function buildGroupProblem(problem: Problem, blocks: Block[]): Problem {
  const leftGroups: GroupNode[] = groupNames(problem.left).map(g => ({
    id:g, mass:sum(membersOf(problem,'left',g).map(m => m.mass)),
    members:membersOf(problem,'left',g),
  }));
  const rightGroups: GroupNode[] = groupNames(problem.right).map(g => ({
    id:g, mass:sum(membersOf(problem,'right',g).map(m => m.mass)),
    members:membersOf(problem,'right',g),
  }));
  const groupArcs: Arc[] = blocks.map(block => ({
    id:block.groupArc, from:block.fromGroup, to:block.toGroup,
    base:block.representativeCost, feature:problem.features.map(() => 0),
  }));
  return {
    name:problem.name + '#rollup',
    left:leftGroups.map(g => ({id:g.id,group:g.id,mass:g.mass})),
    right:rightGroups.map(g => ({id:g.id,group:g.id,mass:g.mass})),
    arcs:groupArcs,
    features:problem.features,
    coefficients:problem.coefficients,
    temperature:problem.temperature,
  };
}

function restoreWeights(problem: Problem, blocks: Block[], options: RollupOptions,
  rules: SolveRules): DirectionReport {
  const kernel = prepare(problem);
  const empty: DirectionReport = {
    state:'unavailable', reason:kernel.state === 'infeasible' ? 'detail-infeasible' : null,
    mapped:[], rejected:[], detailDirection:new Array(problem.arcs.length).fill(0),
    groupResponse:null, tangentStatus:null, residual:null,
  };
  if (kernel.state === 'infeasible') return {...empty, reason:'detail-infeasible'};
  const output = balance(kernel.kernel, rules);
  if (output.status !== 'converged' || !output.values) {
    return {...empty, reason:output.status};
  }
  const byKey = new Map(blocks.map(b => [b.key, b]));
  const arcPos = new Map(problem.arcs.map((a,i) => [a.id, i]));
  const detailDirection = new Array(problem.arcs.length).fill(0);
  const mapped: DirectionReport['mapped'] = [];
  const rejected: DirectionReport['rejected'] = [];
  for (const w of options.weights) {
    const block = byKey.get(w.fromGroup + ':' + w.toGroup);
    if (!block) {
      rejected.push({fromGroup:w.fromGroup,toGroup:w.toGroup,weight:w.weight,reason:'组对不存在'});
      continue;
    }
    if (w.high !== null && w.high > block.capacity + 1e-9) {
      rejected.push({fromGroup:w.fromGroup,toGroup:w.toGroup,weight:w.weight,
        reason:`声明区间上界 ${w.high} 超过真实可实现组量 ${block.capacity}`});
      continue;
    }
    if (block.reachableArcIds.length === 0) {
      rejected.push({fromGroup:w.fromGroup,toGroup:w.toGroup,weight:w.weight,
        reason:'组内没有真正可达的明细边'});
      continue;
    }
    // Group weights land ONLY on reachable detail arcs; forbidden/unreachable
    // edges keep zero instead of receiving an averaged share.
    for (const aid of block.reachableArcIds) detailDirection[arcPos.get(aid)!] += w.weight;
    mapped.push({
      fromGroup:w.fromGroup, toGroup:w.toGroup, weight:w.weight,
      arcIds:[...block.reachableArcIds],
      interval:{low:w.low, high:w.high, capacity:block.capacity},
    });
  }
  let groupResponse: DirectionReport['groupResponse'] = null;
  let tangentStatus: Derivative['status'] | null = null;
  let residual: number | null = null;
  if (options.withDirection && mapped.length) {
    const tangent = direction(kernel.kernel, output, vector(detailDirection,
      problem.arcs.length, -1e6, 1e6, '明细方向'), linearRules());
    tangentStatus = tangent.status;
    residual = tangent.residual;
    if (tangent.values) {
      groupResponse = blocks.map(block => ({
        fromGroup:block.fromGroup, toGroup:block.toGroup,
        detailDirection:sum(block.arcIds.map(aid => tangent.values![arcPos.get(aid)!])),
      }));
    }
  }
  return {
    state:rejected.length && !mapped.length ? 'unavailable' : 'computed',
    reason:null, mapped, rejected, detailDirection, groupResponse, tangentStatus, residual,
  };
}

export function rollup(problem: Problem, rules: SolveRules, raw: unknown = {}): Rollup {
  const options = readOptions(raw);
  const total = Math.max(
    sum(problem.left.map(n => n.mass)),
    sum(problem.right.map(n => n.mass)),
  );
  const detail = prepare(problem);
  const reachableArc = new Set<number>();
  if (detail.state === 'feasible') {
    for (const route of detail.kernel.support.active) reachableArc.add(route.original);
  }
  const blocks = buildBlocks(problem, options.costTolerance, total, reachableArc);
  const groupProblem = buildGroupProblem(problem, blocks);
  if (detail.state === 'infeasible') {
    return {
      state:'infeasible', inputHash:detail.inputHash, rollupHash:'',
      costTolerance:options.costTolerance,
      conservation:{
        left:{detail:0,group:0,delta:0}, right:{detail:0,group:0,delta:0},
        total:{detail:0,group:0,delta:0},
      },
      groupProblem, blocks, plan:null, verdict:'infeasible', direction:null, reuse:null,
    };
  }
  // Conservation on real shifts before/after aggregation.
  const detailLeft = sum(problem.left.map(n => n.mass));
  const detailRight = sum(problem.right.map(n => n.mass));
  const groupLeft = sum(groupProblem.left.map(n => n.mass));
  const groupRight = sum(groupProblem.right.map(n => n.mass));
  const conservation = {
    left:{detail:detailLeft, group:groupLeft, delta:groupLeft - detailLeft},
    right:{detail:detailRight, group:groupRight, delta:groupRight - detailRight},
    total:{detail:detailLeft, group:groupLeft, delta:groupLeft - detailLeft},
  };
  // Cheap group-level solve on the mother graph.
  const groupRun = solve(groupProblem, rules);
  let plan: Rollup['plan'] = null;
  if (groupRun.state === 'feasible' && groupRun.output.values) {
    const values = groupRun.output.values;
    plan = {
      status:groupRun.output.status,
      flows:groupProblem.arcs.map(arc => {
        const i = groupProblem.arcs.findIndex(a => a.id === arc.id);
        const block = blocks.find(b => b.groupArc === arc.id)!;
        const flow = values[i];
        return {
          fromGroup:arc.from, toGroup:arc.to, flow, groupCost:block.representativeCost,
          capacity:block.capacity, fitsCapacity:flow <= block.capacity + 1e-9,
          verdict:block.verdict,
        };
      }),
    };
  }
  const reuse = options.previous !== undefined || options.groupingChanged ||
    options.changedArcs.length ? applyReuse(problem, blocks, options) : null;
  const directionReport = options.weights.length || options.withDirection
    ? restoreWeights(problem, blocks, options, rules) : null;
  const verdict: Rollup['verdict'] = blocks.every(b => b.verdict === 'direct') ? 'liftable' : 'partial';
  const body = {costTolerance:options.costTolerance, conservation, groupProblem, blocks, plan, verdict};
  return {
    state:'evaluated',
    inputHash:detail.kernel.inputHash,
    rollupHash:digest(body),
    ...body,
    direction:directionReport,
    reuse,
  };
}

interface ExpandOptions {
  flows: {fromGroup:string;toGroup:string;flow:number}[];
  costTolerance: number;
}

export interface ExpandResult {
  state: 'expanded';
  inputHash: string;
  rollupHash: string;
  status: string;
  blocks: Block[];
  checks: {
    fromGroup:string; toGroup:string; flow:number;
    state:string; reason:string; capacity:number;
    forbiddenPairs:{from:string;to:string}[];
    detailFlow:number;
    shortageCut:Block['shortageCut'];
  }[];
  detailFlows:{id:string;from:string;to:string;flow:number}[];
  conservation:{
    marginResidual:number; groupRequested:number; detailAccounted:number;
    delta:number; blockTotals:{key:string;flow:number}[];
  };
}

export type ExpandOutcome = ExpandResult |
  {state:'infeasible'; stop:unknown; blocks:Block[]};

function readExpand(raw: unknown): ExpandOptions {
  const d = record(raw, ['flows'], ['costTolerance'], '展开请求');
  const flows = list(d.flows, 1, 400, '组级目标量', entry => {
    const row = record(entry, ['fromGroup','toGroup','flow'], [], '组级目标');
    return {
      fromGroup:id(row.fromGroup, '来源组'),
      toGroup:id(row.toGroup, '接续组'),
      flow:quantity(row.flow, 0, 1e9, '组级目标量'),
    };
  });
  return {
    flows:distinct(flows, f => f.fromGroup + ':' + f.toGroup, '组级目标'),
    costTolerance:quantity(d.costTolerance ?? 0, 0, 1000, '代价差容差'),
  };
}

export function expand(problem: Problem, rules: SolveRules, raw: unknown): ExpandOutcome {
  const options = readExpand(raw);
  const summary = rollup(problem, rules, {costTolerance:options.costTolerance});
  need(summary.state === 'evaluated', '明细母图不可行，无法展开');
  const blockByKey = new Map(summary.blocks.map(b => [b.key, b]));
  // Expensive path: solve the full detail problem on real batches and shifts.
  const detailRun = solve(problem, rules);
  if (detailRun.state === 'infeasible') {
    return {state:'infeasible', stop:detailRun.stop, blocks:summary.blocks};
  }
  const values = detailRun.output.values!;
  const detailBlockTotals = new Map(summary.blocks.map(b => [b.key, 0]));
  for (const [i, arc] of problem.arcs.entries()) {
    const lg = problem.left.find(n => n.id === arc.from)!.group;
    const rg = problem.right.find(n => n.id === arc.to)!.group;
    detailBlockTotals.set(lg + ':' + rg, (detailBlockTotals.get(lg + ':' + rg) ?? 0) + (values?.[i] ?? 0));
  }
  const checks = options.flows.map(target => {
    const block = blockByKey.get(target.fromGroup + ':' + target.toGroup);
    if (!block) {
      return {
        ...target, state:'unknown-group' as const, reason:'none', capacity:0,
        forbiddenPairs:[], detailFlow:0, shortageCut:null,
      };
    }
    const fits = target.flow <= block.capacity + 1e-9;
    return {
      ...target,
      state: (block.verdict === 'direct'
        ? (fits ? 'direct' : 'over-capacity')
        : (fits ? 'needs-refinement' : 'blocked')) as string,
      reason: block.verdict === 'refine-support' ? 'support' :
        block.verdict === 'refine-cost' ? 'cost-gap' : 'none',
      capacity:block.capacity,
      forbiddenPairs:block.forbiddenPairs,
      detailFlow:detailBlockTotals.get(block.key) ?? 0,
      shortageCut:block.shortageCut,
    };
  });
  // Two-side conservation on real shifts after expansion.
  const margins = detailRun.output.margins!;
  const rightTotal = sum(problem.right.map(n => n.mass));
  const marginResidual = Math.max(
    margins.absolute,
    Math.abs(sum(margins.left) - rightTotal),
    Math.abs(sum(margins.right) - rightTotal),
  );
  const groupTotal = sum(options.flows.map(f => f.flow));
  const detailTotal = sum([...detailBlockTotals.values()]);
  return {
    state:'expanded',
    inputHash:summary.inputHash,
    rollupHash:summary.rollupHash,
    status:detailRun.output.status,
    blocks:summary.blocks,
    checks,
    detailFlows:problem.arcs.map((arc,i) => ({id:arc.id, from:arc.from, to:arc.to, flow:values?.[i] ?? 0})),
    conservation:{
      marginResidual,
      groupRequested:groupTotal,
      detailAccounted:detailTotal,
      delta:detailTotal - groupTotal,
      blockTotals:[...detailBlockTotals.entries()].map(([key,flow]) => ({key,flow})),
    },
  };
}
