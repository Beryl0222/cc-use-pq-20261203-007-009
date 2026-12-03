
import {digest, hashField} from '../artifact/canonical.js';
import {reweight, type Problem, type SolveRules} from '../domain/problem.js';
import {distinct,dot,id,integer,list,maximum,need,quantity,record,sum,vector} from '../domain/validate.js';
import {featureAdjoint, linearRules, type LinearRules} from '../numeric/adjoint.js';
import {balance} from '../numeric/balance.js';
import {prepare} from '../support/prepare.js';

interface Observation {
  arc: string;
  value: number;
  weight: number;
}

interface Parameters {
  source: string;
  low: number[];
  high: number[];
  ridge: number;
  step: number;
  tolerance: number;
}

interface FitRequest {
  parameters: Parameters;
  observations: Observation[];
  rounds: number;
  evaluations: number;
  linear: LinearRules;
}

export function fitRequest(problem: Problem, raw: unknown): FitRequest {
  const d=record(raw,['observations'],['low','high','ridge','step','tolerance','rounds','evaluations','linear'],'拟合请求');
  const keys=new Set(problem.arcs.map(e=>e.id));
  const observations=distinct(list(d.observations,1,10000,'观测',v=>{
    const o=record(v,['arc','value','weight'],[],'观测');
    const arc=id(o.arc,'观测边');
    need(keys.has(arc),'观测边未登记');
    return {arc,value:quantity(o.value,0,1e6,'观测货量'),weight:quantity(o.weight,1e-8,1e4,'观测权重')};
  }),v=>v.arc,'观测边');
  const n=problem.features.length;
  need(n>0,'没有可拟合的代价特征');
  const low=vector(d.low??Array(n).fill(-20),n,-100,100,'系数下界');
  const high=vector(d.high??Array(n).fill(20),n,-100,100,'系数上界');
  need(low.every((v,i)=>v<=problem.coefficients[i]&&problem.coefficients[i]<=high[i]),'初始系数不在给定范围内');
  return {
    parameters:{
      source:digest(problem),low,high,
      ridge:quantity(d.ridge??0,0,100,'正则'),
      step:quantity(d.step??1,1e-5,100,'初始步长'),
      tolerance:quantity(d.tolerance??1e-6,1e-12,.1,'拟合公差'),
    },
    observations,
    rounds:integer(d.rounds??20,0,300,'轮数'),
    evaluations:integer(d.evaluations??100,1,300,'独立求解次数'),
    linear:linearRules(d.linear??{}),
  };
}

interface FitState {
  rounds: number;
  coefficients: number[];
}

function readState(raw: unknown, initial: Problem, fingerprint: string, rules: Parameters): FitState {
  if (raw===undefined) return {rounds:0,coefficients:initial.coefficients.slice()};
  const row=record(raw,['fingerprint','rounds','coefficients','digest']);
  const {digest:value,...body}=row;
  need(hashField(value,'拟合前件')===digest(body)&&row.fingerprint===fingerprint,'拟合前件已改变');
  const coefficients=vector(row.coefficients,initial.features.length,-100,100,'已拟合系数');
  need(coefficients.every((v,i)=>rules.low[i]<=v&&v<=rules.high[i]),'已拟合系数超出许可范围');
  return {coefficients,rounds:integer(row.rounds,0,Number.MAX_SAFE_INTEGER,'已办轮数')};
}

function reach(value:number,lo:number,hi:number,gradient:number,step:number) {
  return Math.max(lo,Math.min(hi,value-step*gradient));
}

export function fit(problem: Problem, config:SolveRules, raw:unknown, checkpoint?:unknown) {
  const opts=fitRequest(problem,raw);
  const rules=opts.parameters;
  const fingerprint=digest({rules,observations:opts.observations,config,linear:opts.linear});
  const state=readState(checkpoint,problem,fingerprint,rules);
  const index=new Map(problem.arcs.map((a,i)=>[a.id,i]));
  const observed=opts.observations.map(o=>({...o,offset:index.get(o.arc)!}));
  const normal=sum(observed.map(o=>o.weight));
  let evaluations=0;
  const evaluate = (coefficients:number[]) => {
    const changed=reweight(problem,coefficients);
    const p=prepare(changed);
    need(p.state==='feasible','边际不可行，无法拟合');
    const k=p.kernel;
    const active=new Set(k.support.active.map(e=>e.original));
    for (const o of observed) need(active.has(o.offset)||o.value===0,'观测与结构零冲突：'+o.arc);
    const r=balance(k,config);
    evaluations++;
    if (r.status!=='converged' || !r.values) return null;
    const seed=new Array<number>(r.values.length).fill(0);
    let error=0;
    for (const o of observed) {
      const residual=r.values[o.offset]-o.value;
      error+=o.weight*residual**2/(2*normal);
      seed[o.offset]=o.weight*residual/normal;
    }
    const prior=coefficients.map((v,i)=>v-problem.coefficients[i]);
    const loss=error+rules.ridge*dot(prior,prior)/2;
    return {k,r,seed,prior,loss,error};
  };
  const history: {round:number;loss:number;observationLoss:number;step:number}[]=[];
  let point=evaluate(state.coefficients);
  let status='budget';
  let projected: number | null = null;
  const start=point?.loss??null;
  if (!point) status='balance-unavailable';
  while (point && status==='budget' && history.length<opts.rounds && evaluations<opts.evaluations) {
    const d=featureAdjoint(point.k,point.r,point.seed,opts.linear);
    if (!d.features) {
      status='gradient-unavailable';
      break;
    }
    const gradient=d.features.map((v,i)=>v+rules.ridge*point!.prior[i]);
    const gradientStep=(step:number)=>state.coefficients.map((v,i)=>reach(v,rules.low[i],rules.high[i],gradient[i],step));
    projected=maximum(gradientStep(1).map((v,i)=>v-state.coefficients[i]));
    if (projected<=rules.tolerance) {
      status='stationary';
      break;
    }
    let step=rules.step;
    let accepted=false;
    for (let attempt=0;attempt<18 && evaluations<opts.evaluations;attempt++) {
      const p=gradientStep(step);
      const change=p.map((v,i)=>v-state.coefficients[i]);
      const candidate=evaluate(p);
      if (candidate && candidate.loss<=point.loss+1e-4*dot(gradient,change) && candidate.loss<point.loss) {
        point=candidate;
        state.rounds++;
        state.coefficients=p;
        history.push({round:state.rounds,loss:point.loss,observationLoss:point.error,step});
        accepted=true;
        break;
      }
      step*=.5;
    }
    if (!accepted) {
      status=evaluations>=opts.evaluations?'budget':'step-rejected';
      break;
    }
  }
  const snapshot={...state,fingerprint};
  return {
    status,start,loss:point?.loss??null,observationLoss:point?.error??null,
    evaluations,history,projected,
    observedCoverage:point ? observed.map(o=>({arc:o.arc,measured:o.value,estimated:point!.r.values![o.offset]})) : [],
    result:point? {hash:point.k.inputHash,support:point.k.supportHash,mass:point.r.margins!.total}:null,
    checkpoint:{...snapshot,digest:digest(snapshot)},
  };
}
