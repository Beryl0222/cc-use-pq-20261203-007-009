
import {readProblem,readRules,type Problem,type SolveRules} from '../domain/problem.js';
import {compareId,distinct,id,integer,list,need,record} from '../domain/validate.js';
import {solve} from '../artifact/run.js';

interface Job {
  id: string;
  problem: Problem;
  weight: number;
  rules: SolveRules;
  checkpoint: unknown;
}

function readJob(value:unknown) {
  const d=record(value,['id','problem','priority'],['rules','checkpoint'],'任务');
  return {
    id:id(d.id,'任务'),
    problem:readProblem(d.problem),
    weight:integer(d.priority,-20,20,'任务优先级'),
    rules:readRules(d.rules??{}),
    checkpoint:d.checkpoint??undefined,
  };
}

type JobState='converged'|'budget'|'numeric'|'infeasible'|'error'|'deferred';
interface Row {
  id:string;
  priority:number;
  status:JobState;
  visits:number;
  report:unknown;
  checkpoint:unknown;
  note:string|null;
}

export function schedule(raw:unknown) {
  const d=record(raw,['jobs','visits'],[],'批量运行');
  const total=integer(d.visits,0,300_000_000,'本批扫描预算');
  const jobs:Job[]=distinct(list(d.jobs,1,50,'任务',readJob),x=>x.id,'任务');
  jobs.sort((a,b)=>b.weight-a.weight||compareId(a.id,b.id));
  let free=total;
  const results:Row[]=[];
  for (const job of jobs) {
    if (!free && job.problem.arcs.length>0) {
      results.push({
        id:job.id,priority:job.weight,status:'deferred',visits:0,report:null,
        checkpoint:job.checkpoint??null,note:'本批没有剩余边访问名额',
      });
      continue;
    }
    try {
      const r=solve(job.problem,{...job.rules,visits:Math.min(free,job.rules.visits)},job.checkpoint);
      if (r.state==='infeasible') {
        results.push({
          id:job.id,priority:job.weight,status:'infeasible',visits:0,
          report:r.stop,checkpoint:null,note:'边际条件不满足',
        });
        continue;
      }
      const used=r.output.visits;
      need(used<=free,'求解报告与批次额度不一致');
      free-=used;
      results.push({
        id:job.id,priority:job.weight,status:r.output.status,visits:used,
        report:r.report,checkpoint:r.output.checkpoint,note:null,
      });
    } catch(error) {
      results.push({
        id:job.id,priority:job.weight,status:'error',visits:0,report:null,checkpoint:job.checkpoint??null,
        note:error instanceof Error?error.message:String(error),
      });
    }
  }
  return {
    limit:total,spent:total-free,remaining:free,
    processed:results.filter(r=>r.status!=='deferred').length,results,
  };
}
