
import {readFileSync} from 'node:fs';
import {strict as a} from 'node:assert';
import {readProblem,readRules,type Problem} from '../src/domain/problem.js';
import {prepare} from '../src/support/prepare.js';
import {balance} from '../src/numeric/balance.js';

export function example():Problem {
  return readProblem(JSON.parse(readFileSync(new URL('../../examples/transfer.json',import.meta.url),'utf8')));
}

export function kernel(p=example()) {
  const t=prepare(p);
  a.equal(t.state,'feasible');
  if (t.state!=='feasible') throw new Error('合成算例不可行');
  return t.kernel;
}

export function solved(p=example()) {
  const k=kernel(p);
  const b=balance(k,readRules({tolerance:1e-11}));
  a.equal(b.status,'converged');
  return {k,b};
}

export function close(x:number,y:number,tolerance=1e-8) {
  a.ok(Math.abs(x-y)<tolerance, String(x)+' 对比 '+String(y));
}

export function triple():Problem {
  const p=example();
  p.left.push({id:'c',group:'yard-west',mass:1});
  p.right.push({id:'z',group:'line-north',mass:1});
  p.arcs.push({id:'cz',from:'c',to:'z',base:1.7,feature:[.5,1]});
  return readProblem(p);
}

export function forced():Problem {
  const p=triple();
  p.arcs.push({id:'az',from:'a',to:'z',base:-4,feature:[2,1]});
  return readProblem(p);
}
