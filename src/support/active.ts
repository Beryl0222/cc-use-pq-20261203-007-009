
import {masses, type Problem} from '../domain/problem.js';
import {sum} from '../domain/validate.js';
import {Residual,stronglyConnected} from './flow.js';

export interface Stop {
  kind: 'total-mismatch' | 'cut';
  desired: number;
  reachable: number;
  shortage: number;
  sourceIds: string[];
  destinationIds: string[];
}

export interface Route {
  from: number;
  to: number;
  original: number;
}

export interface Component {
  left: number[];
  right: number[];
  arcs: number[];
}

interface Success {
  state: 'feasible';
  active: Route[];
  excluded: {id:string;cause:'zero-margin'|'forced-zero'}[];
  components: Component[];
  left: Float64Array;
  right: Float64Array;
  rows: number[][];
  columns: number[][];
  total: number;
}

export type Support = Success | {state:'infeasible'; stop:Stop};
export type ActiveSupport = Success;

function positions(problem: Problem): Route[] {
  const left = new Map(problem.left.map((v,i) => [v.id,i]));
  const right = new Map(problem.right.map((v,i) => [v.id,i]));
  return problem.arcs.map((e,original) => ({from:left.get(e.from)!,to:right.get(e.to)!,original}));
}

function adjacency(shape: number, edges: Route[], side: 'from' | 'to'): number[][] {
  const groups: number[][] = Array.from({length:shape},() => []);
  for (const [i,arc] of edges.entries()) groups[arc[side]].push(i);
  return groups;
}

function components(n: number, m: number, graph: Int32Array, active: Route[]): Component[] {
  const groups = new Map<number,{left:Set<number>;right:Set<number>;arcs:number[]}>();
  for (const [i,e] of active.entries()) {
    const key = graph[e.from] === graph[e.to + n] ? graph[e.from] : -1;
    if (key < 0 || e.from >= n || e.to >= m) throw new Error('可行支撑结构不一致');
    let group = groups.get(key);
    if (!group) {
      group = {left:new Set(),right:new Set(),arcs:[]};
      groups.set(key,group);
    }
    group.left.add(e.from);
    group.right.add(e.to);
    group.arcs.push(i);
  }
  return [...groups.values()].map(g => ({
    left:[...g.left].sort((a,b) => a-b),
    right:[...g.right].sort((a,b) => a-b),
    arcs:g.arcs,
  }));
}

export function activeSupport(problem: Problem): Support {
  const {left,right,leftTotal,rightTotal} = masses(problem);
  const total = Math.max(leftTotal,rightTotal);
  const epsilon = Math.max(1e-12, Number.EPSILON * total * 8);
  if (Math.abs(leftTotal-rightTotal) > epsilon) {
    return {state:'infeasible',stop:{
      kind:'total-mismatch',desired:total,reachable:Math.min(leftTotal,rightTotal),
      shortage:Math.abs(leftTotal-rightTotal),sourceIds:[],destinationIds:[],
    }};
  }
  const n = left.length;
  const m = right.length;
  const source = n + m;
  const sink = source + 1;
  const engine = new Residual(sink+1,epsilon);
  for (const [i,value] of left.entries()) engine.add(source,i,value);
  for (const [j,value] of right.entries()) engine.add(n+j,sink,value);
  const all = positions(problem);
  const hasMass = (arc:Route) => left[arc.from] > 0 && right[arc.to] > 0;
  const viable = all.filter(hasMass);
  // More than the complete left margin prevents an allowed arc becoming a cut bottleneck.
  const references = viable.map(arc => engine.add(arc.from,n+arc.to,2*total+1));
  const moved = engine.solve(source,sink,leftTotal);
  if (leftTotal-moved > epsilon) {
    const reached = engine.reachable();
    const a = problem.left.filter((_,i) => reached[i]);
    const b = problem.right.filter((_,i) => reached[n+i]);
    return {state:'infeasible',stop:{
      kind:'cut',desired:sum(a.map(v => v.mass)),reachable:sum(b.map(v => v.mass)),
      shortage:sum(a.map(v => v.mass))-sum(b.map(v => v.mass)),sourceIds:a.map(v => v.id),
      destinationIds:b.map(v => v.id),
    }};
  }
  const graph: number[][] = Array.from({length:n+m},() => []);
  for (const [i,arc] of viable.entries()) {
    graph[arc.from].push(n+arc.to);
    if (engine.sent(references[i]) > epsilon) graph[n+arc.to].push(arc.from);
  }
  const groups = stronglyConnected(graph);
  const active = viable.filter(e => groups[e.from] === groups[n+e.to]);
  const present = new Set(active.map(e => e.original));
  return {
    state:'feasible',left,right,active,total,
    excluded:all.filter(e => !present.has(e.original)).map(e => ({
      id:problem.arcs[e.original].id,cause:hasMass(e)?'forced-zero':'zero-margin',
    })),
    components:components(n,m,groups,active),
    rows:adjacency(n,active,'from'),
    columns:adjacency(m,active,'to'),
  };
}

export function degreeSummary(support: ActiveSupport) {
  const occupiedRows = support.rows.filter(r => r.length > 0);
  const occupiedColumns = support.columns.filter(r => r.length > 0);
  const dof = support.active.length - occupiedRows.length - occupiedColumns.length + support.components.length;
  return {
    active: support.active.length,
    excluded: support.excluded.length,
    independentDirections:dof,
    maximumRow:occupiedRows.reduce((n,r) => Math.max(n,r.length),0),
    maximumColumn:occupiedColumns.reduce((n,r) => Math.max(n,r.length),0),
    components:support.components.map(c => ({
      left:c.left.length,right:c.right.length,edges:c.arcs.length,
      independentDirections:c.arcs.length-c.left.length-c.right.length+1,
    })),
  };
}
