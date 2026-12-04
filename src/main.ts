
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {canonical} from './artifact/canonical.js';
import {distinguish,read,save} from './artifact/files.js';
import {fromArtifact,replay,seal,solve} from './artifact/run.js';
import {fit} from './analysis/calibrate.js';
import {frontier} from './analysis/frontier.js';
import {identification} from './analysis/identification.js';
import {reportObservations} from './analysis/observations.js';
import {massRanges} from './support/range.js';
import {audit} from './numeric/log-audit.js';
import {price} from './analysis/price.js';
import {trace} from './analysis/trace.js';
import {selection} from './analysis/selection.js';
import {closures} from './analysis/closures.js';
import {checkDirection} from './analysis/check-direction.js';
import {schedule} from './analysis/jobs.js';
import {difference} from './analysis/metrics.js';
import {rollup,expand} from './analysis/rollup.js';
import {readProblem,readRules} from './domain/problem.js';
import {need,quantity,record} from './domain/validate.js';
import {featureAdjoint,linearRules} from './numeric/adjoint.js';

function count(args:string[],low:number,high=low) {
  need(args.length>=low && args.length<=high,'参数数量有误，使用 help 查看');
}

const optional = (path?:string) => path ? read(path) : Promise.resolve(undefined);

const methods = {
  async solve(args:string[]) {
    count(args,2,4);
    const [input,output,options,checkpoint]=args;
    distinguish(output,input,options,checkpoint);
    const p=readProblem(await read(input));
    const settings=readRules(await optional(options));
    const document=seal(p,settings,await optional(checkpoint));
    await save(output,document);
    const result=document.result;
    if (result.state==='infeasible') return {state:'infeasible',detail:result.stop,digest:document.digest};
    return {state:result.report.status,digest:document.digest,residual:result.report.checks.residual,
      sweeps:result.checkpoint.sweeps};
  },
  async checkpoint(args:string[]) {
    count(args,2);
    const [input,output]=args;
    distinguish(output,input);
    const raw=await read(input);
    const verified=replay(raw);
    need(verified.equal && verified.state==='feasible','需要一致的可行求解制品');
    const item=raw as ReturnType<typeof seal>;
    need(item.result.state==='feasible','无可用检查点');
    await save(output,item.result.checkpoint);
    return {sweeps:item.result.checkpoint.sweeps,digest:item.result.checkpoint.digest};
  },
  async verify(args:string[]) {
    count(args,1);
    return replay(await read(args[0]));
  },
  async direction(args:string[]) {
    count(args,3);
    const [input,parameters,output]=args;
    distinguish(output,input,parameters);
    const checked=checkDirection(readProblem(await read(input)),await read(parameters));
    await save(output,checked);
    return {state:checked.status,error:checked.error??null,transposeError:checked.transposeError??null};
  },
  async adjoint(args:string[]) {
    count(args,3);
    const [input,query,output]=args;
    distinguish(output,input,query);
    const p=readProblem(await read(input));
    const req=record(await read(query),['seed'],['solve','linear'],'反向请求');
    const r=solve(p,readRules(req.solve??{}));
    need(r.state==='feasible','边际不可行');
    const out=featureAdjoint(r.kernel,r.output,req.seed,linearRules(req.linear??{}));
    await save(output,{inputHash:r.kernel.inputHash,...out});
    return {state:out.status,residual:out.residual};
  },
  async fit(args:string[]) {
    count(args,3,5);
    const [input,request,output,options,checkpoint]=args;
    distinguish(output,input,request,options,checkpoint);
    const p=readProblem(await read(input));
    const config=readRules(await optional(options));
    const out=fit(p,config,await read(request),await optional(checkpoint));
    await save(output,out);
    return {state:out.status,loss:out.loss,rounds:out.checkpoint.rounds};
  },
  async compare(args:string[]) {
    count(args,3,4);
    const [left,right,output,threshold]=args;
    distinguish(output,left,right);
    const [a,b]=await Promise.all([read(left),read(right)]);
    const min=quantity(threshold===undefined ? 1e-6 : Number(threshold),0,1e6,'变化阈值');
    const diff=difference(fromArtifact(a).report,fromArtifact(b).report,min);
    await save(output,diff);
    return {largest:diff.largest,objectiveDelta:diff.objectiveDelta};
  },
  async range(args:string[]) {
    count(args,3);
    const [input,request,output]=args;
    distinguish(output,input,request);
    const ranges=massRanges(readProblem(await read(input)),await read(request));
    await save(output,ranges);
    return {state:ranges.state,available:ranges.state==='feasible'?ranges.arcs.length:0};
  },
  async frontier(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const result=frontier(readProblem(await read(input)),readRules(await optional(options)),await read(request));
    await save(output,result);
    return {state:'evaluated',comparable:result.comparable,visits:result.used};
  },
  async observations(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const result=reportObservations(readProblem(await read(input)),readRules(await optional(options)),await read(request));
    await save(output,result);
    return {state:result.state};
  },
  async identify(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const result=identification(readProblem(await read(input)),readRules(await optional(options)),await read(request));
    await save(output,result);
    return {state:result.state,rank:'rank' in result?result.rank:null};
  },
  async audit(args:string[]) {
    count(args,2,4);
    const [input,output,options,previous]=args;
    distinguish(output,input,options,previous);
    const config=readRules(await optional(options));
    const r=solve(readProblem(await read(input)),config,await optional(previous));
    const result=r.state==='feasible'?audit(r.kernel,r.output,config):r;
    await save(output,result);
    return {state:r.state,checks:'evidence' in result?result.evidence.length:0};
  },
  async price(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const p=readProblem(await read(input));
    const r=price(p,readRules(await optional(options)),await read(request));
    await save(output,r);
    return {state:r.state};
  },
  async trace(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const p=readProblem(await read(input));
    const r=trace(p,readRules(await optional(options)),await read(request));
    await save(output,r);
    return {state:'sampled',points:r.history.length};
  },
  async select(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const p=readProblem(await read(input));
    const r=selection(p,readRules(await optional(options)),await read(request));
    await save(output,r);
    return {state:r.status,candidates:r.pareto.length,undecided:r.undecided.length};
  },
  async closures(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const p=readProblem(await read(input));
    const result=closures(p,readRules(await optional(options)),await read(request));
    await save(output,result);
    return {state:result.state};
  },
  async batch(args:string[]) {
    count(args,2);
    const [input,output]=args;
    distinguish(output,input);
    const result=schedule(await read(input));
    await save(output,result);
    return {spent:result.spent,processed:result.processed};
  },
  async rollup(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const result=rollup(readProblem(await read(input)),readRules(await optional(options)),await read(request));
    await save(output,result);
    return {state:result.state,verdict:result.verdict,
      blocks:result.blocks.length,
      direct:result.blocks.filter(b=>b.verdict==='direct').length,
      refineSupport:result.blocks.filter(b=>b.verdict==='refine-support').length,
      refineCost:result.blocks.filter(b=>b.verdict==='refine-cost').length};
  },
  async expand(args:string[]) {
    count(args,3,4);
    const [input,request,output,options]=args;
    distinguish(output,input,request,options);
    const result=expand(readProblem(await read(input)),readRules(await optional(options)),await read(request));
    await save(output,result);
    if (result.state!=='expanded') return {state:result.state,checks:0,marginResidual:null};
    return {state:result.state,checks:result.checks.length,
      marginResidual:result.conservation.marginResidual};
  },
};
const help=[
  'solve PROBLEM OUTPUT [RULES] [CHECKPOINT]',
  'checkpoint RESULT OUTPUT',
  'verify RESULT',
  'direction PROBLEM REQUEST OUTPUT',
  'adjoint PROBLEM REQUEST OUTPUT',
  'fit PROBLEM REQUEST OUTPUT [RULES] [CHECKPOINT]',
  'compare A B OUTPUT [MINIMUM_CHANGE]',
  'range PROBLEM QUERY OUTPUT',
  'frontier PROBLEM REQUEST OUTPUT [RULES]',
  'observations PROBLEM REQUEST OUTPUT [RULES]',
  'identify PROBLEM REQUEST OUTPUT [RULES]',
  'audit PROBLEM OUTPUT [RULES] [CHECKPOINT]',
  'price PROBLEM REQUEST OUTPUT [RULES]',
  'trace PROBLEM REQUEST OUTPUT [RULES]',
  'select PROBLEM REQUEST OUTPUT [RULES]',
  'closures PROBLEM REQUEST OUTPUT [RULES]',
  'batch REQUEST OUTPUT',
  'rollup PROBLEM REQUEST OUTPUT [RULES]',
  'expand PROBLEM REQUEST OUTPUT [RULES]',
];

export async function main(argv:string[]) {
  try {
    const [operation,...args]=argv;
    if (!operation || operation==='help' || operation==='--help') {
      console.log(canonical({usage:'npm start -- COMMAND ARGUMENTS',commands:help}));
      return 0;
    }
    need(Object.hasOwn(methods,operation),'未知命令 '+operation);
    const result=await methods[operation as keyof typeof methods](args);
    console.log(canonical(result));
    return 'equal' in result && !result.equal ? 2 : 0;
  } catch (error) {
    console.error(canonical({error:error instanceof Error?error.message:String(error)}));
    return 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  process.exitCode=await main(process.argv.slice(2));
}
