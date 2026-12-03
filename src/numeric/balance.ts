
import {digest, hashField} from '../artifact/canonical.js';
import type {SolveRules} from '../domain/problem.js';
import {integer, need, record, sum, vector} from '../domain/validate.js';
import type {Kernel} from '../support/prepare.js';

export interface Checkpoint {
  schema: 1;
  inputHash: string;
  supportHash: string;
  left: number[];
  right: number[];
  sweeps: number;
  digest: string;
}

type Potential = {
  left: Float64Array;
  right: Float64Array;
  sweeps: number;
};

export interface Margins {
  left: Float64Array;
  right: Float64Array;
  absolute: number;
  relative: number;
  total: number;
  underflow: number;
}

export interface Balance {
  status: 'converged' | 'budget' | 'numeric';
  checkpoint: Checkpoint;
  visits: number;
  progress: {sweep:number; absolute:number;relative:number}[];
  values: Float64Array | null;
  margins: Margins | null;
  objectives: Objectives | null;
}
interface Objectives {
  transport: number;
  regularized: number;
  dual: number;
  gap: number;
}

function restore(kernel: Kernel, checkpoint: unknown): Potential {
  const {support} = kernel;
  if (checkpoint === undefined) {
    return {left:new Float64Array(support.left.length),right:new Float64Array(support.right.length),sweeps:0};
  }
  const raw = record(checkpoint,['schema','inputHash','supportHash','left','right','sweeps','digest']);
  const {digest:checksum,...body} = raw;
  need(raw.schema === 1 && kernel.inputHash === hashField(raw.inputHash,'算例') &&
    kernel.supportHash === hashField(raw.supportHash,'支撑'),'接续迭代前件不同');
  need(digest(body) === hashField(checksum,'检查点'),'检查点内容已改变');
  const left = Float64Array.from(vector(raw.left,support.left.length,-1e8,1e8,'左势'));
  const right = Float64Array.from(vector(raw.right,support.right.length,-1e8,1e8,'右势'));
  return {left,right,sweeps:integer(raw.sweeps,0,Number.MAX_SAFE_INTEGER,'已扫描')};
}

function saved(kernel: Kernel, p: Potential): Checkpoint {
  const body = {
    schema:1 as const,
    inputHash:kernel.inputHash,
    supportHash:kernel.supportHash,
    left:[...p.left],
    right:[...p.right],
    sweeps:p.sweeps,
  };
  return {...body,digest:digest(body)};
}

function lse(indices: number[], at: (e:number)=>number): number {
  let largest = -Infinity;
  for (const i of indices) largest = Math.max(largest,at(i));
  return largest + Math.log(sum(indices.map(i => Math.exp(at(i)-largest))));
}

function step(kernel: Kernel,p:Potential) {
  const {support,logWeight} = kernel;
  for (const [row,indices] of support.rows.entries()) {
    if (indices.length) p.left[row] = kernel.logLeft[row] -
      lse(indices,e => logWeight[e]+p.right[support.active[e].to]);
  }
  for (const [col,indices] of support.columns.entries()) {
    if (indices.length) p.right[col] = kernel.logRight[col] -
      lse(indices,e => logWeight[e]+p.left[support.active[e].from]);
  }
  for (const group of support.components) {
    const center = p.right[group.right[0]];
    for (const i of group.left) p.left[i] += center;
    for (const j of group.right) p.right[j] -= center;
  }
  p.sweeps++;
}

export function inspect(kernel: Kernel, p: Pick<Potential,'left'|'right'>): {
  values:Float64Array; margins:Margins; objectives:Objectives;
} | null {
  const {support,logWeight} = kernel;
  const values = new Float64Array(kernel.problem.arcs.length);
  const left = new Float64Array(support.left.length);
  const right = new Float64Array(support.right.length);
  let underflow = 0;
  let transport = 0;
  let entropy = 0;
  for (const [i,e] of support.active.entries()) {
    const exponent = logWeight[i] + p.left[e.from] + p.right[e.to];
    const value = Math.exp(exponent);
    if (!Number.isFinite(value)) return null;
    if (value === 0) underflow++;
    values[e.original] = value;
    left[e.from] += value;
    right[e.to] += value;
    transport += value*kernel.cost[e.original];
    if (value > 0) entropy += value*(exponent-1);
  }
  let absolute = 0;
  let relative = 0;
  for (const [actual,initial] of [[left,support.left],[right,support.right]]) {
    for (const [i,expected] of initial.entries()) {
      const delta = Math.abs(actual[i]-expected);
      absolute = Math.max(absolute,delta);
      relative = Math.max(relative,delta/Math.max(1,expected));
    }
  }
  const total = sum(left);
  const t = kernel.problem.temperature;
  const scale = sum(support.left.map((x,i) => x*p.left[i]))+sum(support.right.map((x,i) => x*p.right[i]));
  const regularized = transport+t*entropy;
  const dual = t*(scale-total);
  if (!Number.isFinite(regularized) || !Number.isFinite(dual)) return null;
  return {values,margins:{left,right,absolute,relative,total,underflow},objectives:{
    transport,regularized,dual,gap:regularized-dual,
  }};
}

export function balance(kernel: Kernel,rules:SolveRules,raw?:unknown): Balance {
  const p = restore(kernel,raw);
  const edges = kernel.support.active.length;
  const scan = 4*edges;
  const progress: Balance['progress'] = [];
  let visits=0;
  let current: ReturnType<typeof inspect> = null;
  const check = () => {
    current = inspect(kernel,p);
    visits += edges;
    if (current) progress.push({
      sweep:p.sweeps,absolute:current.margins.absolute,relative:current.margins.relative,
    });
    return current;
  };
  let status: Balance['status'] = 'budget';
  if (edges <= rules.visits && (raw !== undefined || edges === 0 || rules.sweeps === 0)) {
    const first = check();
    if (first && first.margins.relative <= rules.tolerance) status='converged';
  }
  for (let i=0; i<rules.sweeps && status==='budget'; i++) {
    if (visits+scan+edges > rules.visits) break;
    step(kernel,p);
    visits += scan;
    if ((i+1)%rules.checkEvery!==0 && i+1<rules.sweeps && visits+scan+edges<=rules.visits) continue;
    const measurement = check();
    if (!measurement) status='numeric';
    else if (measurement.margins.relative<=rules.tolerance) status='converged';
  }
  if (progress.at(-1)?.sweep!==p.sweeps && visits+edges<=rules.visits && status!=='numeric') {
    const measurement = check();
    if (!measurement) status='numeric';
    else if (measurement.margins.relative<=rules.tolerance) status='converged';
  }
  const final = current as ReturnType<typeof inspect>;
  return {
    status,checkpoint:saved(kernel,p),visits,progress,
    values:final?.values ?? null,margins:final?.margins ?? null,objectives:final?.objectives ?? null,
  };
}
