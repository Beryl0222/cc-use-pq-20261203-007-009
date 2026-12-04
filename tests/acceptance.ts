
import {strict as a} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {seal} from '../src/artifact/run.js';
import {digest} from '../src/artifact/canonical.js';
import {example,forced} from './support.js';
const executable=fileURLToPath(new URL('../src/main.js',import.meta.url));
function invoke(args:string[]) {
  return spawnSync(process.execPath,[executable,...args],{encoding:'utf8',timeout:3000});
}
function run(...args:string[]) {
  const output=invoke(args);
  a.equal(output.status,0,output.stderr||output.stdout);
  return JSON.parse(output.stdout);
}

export async function acceptance() {
  const root=await mkdtemp(join(tmpdir(),'rail-test-'));
  const file=(name:string)=>join(root,name+'.json');
  const put=(name:string,data:unknown)=>writeFile(file(name),JSON.stringify(data));
  const get=async<T>(name:string):Promise<T>=>JSON.parse(await readFile(file(name),'utf8'));
  try {
    const p=forced();
    p.left[0].mass=.8;
    p.left[1].mass=1.2;
    await put('problem',p);
    await put('options',{sweeps:1});
    await put('wide',{tolerance:1e-11});
    const first=run('solve',file('problem'),file('draft'),file('options'));
    a.equal(first.state,'budget');
    a.equal(first.sweeps,1);
    const checkpoint=run('checkpoint',file('draft'),file('frontier'));
    a.equal(checkpoint.sweeps,1);
    const r=run('solve',file('problem'),file('complete'),file('wide'),file('frontier'));
    a.equal(r.state,'converged');
    a.ok(r.sweeps>1);
    a.ok(r.residual<1e-10);
    const reference=await get<ReturnType<typeof seal>>('complete');
    if (reference.result.state!=='feasible') throw new Error('算例输入不可行');
    a.equal(reference.result.report.arcs.find(a=>a.id==='az')?.reason,'forced-zero');
    a.equal(reference.result.report.arcs.find(a=>a.id==='az')?.flow,0);
    a.equal(run('verify',file('complete')).equal,true);
    await put('direction',{costDirection:[1,.2,0,.4,-1,4],seed:[1,-2,0,1,-1,0],solve:{tolerance:1e-11}});
    const tangent=run('direction',file('problem'),file('direction'),file('difference'));
    a.equal(tangent.state,'computed');
    a.ok(tangent.error<1e-5);
    a.ok(tangent.transposeError<1e-7);
    const alternative=example();
    await put('new',alternative);
    run('solve',file('new'),file('new-run'));
    const comparison=run('compare',file('complete'),file('new-run'),file('changes'));
    a.ok(comparison.largest>0);
    const audit=run('audit',file('problem'),file('audit'),file('wide'),file('frontier'));
    a.equal(audit.state,'feasible');
    a.equal(audit.checks,5);
    const modified=structuredClone(reference);
    if (modified.result.state!=='feasible') throw new Error('制品结构变了');
    modified.result.report.arcs[0].flow=999;
    await put('damaged',modified);
    let wrong=invoke(['verify',file('damaged')]);
    a.equal(wrong.status,1);
    a.match(wrong.stderr,/摘要错误/);
    const {digest:previous,...body}=modified;
    a.equal(previous,reference.digest);
    await put('altered',{...body,digest:digest(body)});
    wrong=invoke(['verify',file('altered')]);
    a.equal(wrong.status,2);
    a.equal(JSON.parse(wrong.stdout).equal,false);
    return {converged:r.state,sweeps:r.sweeps,residual:r.residual,derivative:tangent.error,replayed:true};
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}

if (process.argv[1]===fileURLToPath(import.meta.url)) console.log(JSON.stringify(await acceptance()));

const rollupInput=fileURLToPath(new URL('../../examples/rollup.json',import.meta.url));

export async function rollupAcceptance() {
  const root=await mkdtemp(join(tmpdir(),'rail-rollup-'));
  const file=(name:string)=>join(root,name+'.json');
  const put=(name:string,data:unknown)=>writeFile(file(name),JSON.stringify(data));
  const get=async<T>(name:string):Promise<T>=>JSON.parse(await readFile(file(name),'utf8'));
  try {
    await put('request',{costTolerance:0.1,direction:true,weights:[
      {fromGroup:'A',toGroup:'P',weight:1,low:0,high:2},
      {fromGroup:'B',toGroup:'R',weight:-2,low:0,high:1.4},
    ]});
    const summary=run('rollup',rollupInput,file('request'),file('rolled'));
    a.equal(summary.state,'evaluated');
    a.equal(summary.verdict,'partial');
    a.equal(summary.refineSupport,1);
    a.equal(summary.refineCost,1);
    const rolled = await get<any>('rolled');
    a.equal(rolled.blocks.find((b:any)=>b.key==='A:P').verdict,'refine-support');
    a.deepEqual(rolled.blocks.find((b:any)=>b.key==='A:P').forbiddenPairs,[{from:'a1',to:'q'}]);
    a.equal(rolled.blocks.find((b:any)=>b.key==='B:R').verdict,'refine-cost');
    a.ok(Math.abs(rolled.conservation.total.delta)<1e-12);
    a.equal(rolled.direction.rejected.length,0);
    await put('expand',{costTolerance:0.1,flows:[
      {fromGroup:'A',toGroup:'P',flow:2},{fromGroup:'B',toGroup:'R',flow:2},
    ]});
    const expanded=run('expand',rollupInput,file('expand'),file('detail'));
    a.equal(expanded.state,'expanded');
    a.ok(expanded.marginResidual!<1e-9);
    const detail = await get<any>('detail');
    a.deepEqual(detail.checks.map((c:any)=>[c.fromGroup+':'+c.toGroup,c.reason,c.state]),
      [['A:P','support','needs-refinement'],['B:R','cost-gap','needs-refinement']]);
    return {verdict:summary.verdict,expanded:expanded.state};
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
