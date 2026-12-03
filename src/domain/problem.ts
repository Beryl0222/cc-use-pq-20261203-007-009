
import {compareId, distinct, dot, id, integer, list, need, quantity, record, sum, vector} from './validate.js';

export interface Node {
  id: string;
  group: string;
  mass: number;
}

export interface Arc {
  id: string;
  from: string;
  to: string;
  base: number;
  feature: number[];
}

export interface Problem {
  name: string;
  left: Node[];
  right: Node[];
  arcs: Arc[];
  features: string[];
  coefficients: number[];
  temperature: number;
}

export interface SolveRules {
  tolerance: number;
  sweeps: number;
  visits: number;
  checkEvery: number;
}

const defaults: SolveRules = {
  tolerance: 1e-9,
  sweeps: 1500,
  visits: 70_000_000,
  checkEvery: 5,
};

function readNode(value: unknown): Node {
  const d = record(value, ['id', 'group', 'mass'], [], '货量节点');
  const mass = quantity(d.mass, 0, 1e6, '节点货量');
  need(mass === 0 || mass >= 1e-4, '非零货量低于输入分辨率');
  return {id:id(d.id,'节点'),group:id(d.group,'分组'),mass};
}

function readArc(value: unknown, features: string[], left: Set<string>, right: Set<string>): Arc {
  const d = record(value, ['id', 'from', 'to', 'base', 'feature'], [], '接续连接');
  const from = id(d.from,'来源批次');
  const to = id(d.to,'接续批次');
  need(left.has(from) && right.has(to), '连接引用了未登记的批次');
  return {
    id: id(d.id,'连接'),
    from,
    to,
    base: quantity(d.base,-500,500,'基础代价'),
    feature: vector(d.feature,features.length,-50,50,'代价特征'),
  };
}

export function readProblem(value: unknown): Problem {
  const d = record(value,['name','left','right','arcs','features','coefficients','temperature'],[],'接续算例');
  const left = distinct(list(d.left,1,800,'来源批次',readNode),v => v.id,'来源批次');
  const right = distinct(list(d.right,1,800,'接续批次',readNode),v => v.id,'接续批次');
  const features = distinct(list(d.features,0,20,'特征',v => id(v,'特征')),v => v,'特征');
  const from = new Set(left.map(v => v.id));
  const to = new Set(right.map(v => v.id));
  const arcs = distinct(list(d.arcs,0,30000,'允许连接',v => readArc(v,features,from,to)),v => v.id,'连接');
  distinct(arcs, v => v.from + ':' + v.to, '两端组合');
  return {
    name:id(d.name,'算例'),
    left:left.sort((a,b) => compareId(a.id,b.id)),
    right:right.sort((a,b) => compareId(a.id,b.id)),
    arcs:arcs.sort((a,b) => compareId(a.id,b.id)),
    features,
    coefficients:vector(d.coefficients,features.length,-100,100,'特征系数'),
    temperature:quantity(d.temperature,.05,100,'熵温度'),
  };
}

export function readRules(value: unknown = {}): SolveRules {
  const d = record(value,[],Object.keys(defaults),'求解选项');
  return {
    tolerance:quantity(d.tolerance ?? defaults.tolerance,1e-12,1e-3,'残差上限'),
    sweeps:integer(d.sweeps ?? defaults.sweeps,0,20000,'双边扫描次数'),
    visits:integer(d.visits ?? defaults.visits,0,300_000_000,'访问限额'),
    checkEvery:integer(d.checkEvery ?? defaults.checkEvery,1,500,'检查间隔'),
  };
}

export function costs(problem: Problem): Float64Array {
  return Float64Array.from(problem.arcs, arc => {
    return arc.base + dot(arc.feature,problem.coefficients);
  });
}

export function masses(problem: Problem) {
  const left = Float64Array.from(problem.left,v => v.mass);
  const right = Float64Array.from(problem.right,v => v.mass);
  return {left,right,leftTotal:sum(left),rightTotal:sum(right)};
}

export function reweight(problem: Problem, values: number[]): Problem {
  const coefficients = vector(values,problem.features.length,-100,100,'新系数');
  return {...problem,coefficients};
}
