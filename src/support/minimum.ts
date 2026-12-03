
import {costs,type Problem} from '../domain/problem.js';
import {need,sum} from '../domain/validate.js';
import {activeSupport} from './active.js';

interface Connection {
  to:number;
  back:number;
  cap:number;
  cost:number;
}

class Heap {
  private readonly queue:{at:number;length:number}[]=[];
  get size(){return this.queue.length;}

  push(at:number,length:number) {
    const q=this.queue;
    let offset=q.length;
    q.push({at,length});
    while (offset>0) {
      const parent=(offset-1)>>1;
      if (q[parent].length<=q[offset].length) break;
      [q[parent],q[offset]]=[q[offset],q[parent]];
      offset=parent;
    }
  }

  pop() {
    const q=this.queue;
    const first=q[0];
    const tail=q.pop()!;
    if (q.length===0) return first;
    q[0]=tail;
    for (let offset=0;;) {
      const left=offset*2+1;
      const right=left+1;
      if (left>=q.length) break;
      const minimum=right<q.length&&q[right].length<q[left].length?right:left;
      if (q[offset].length<=q[minimum].length) break;
      [q[offset],q[minimum]]=[q[minimum],q[offset]];
      offset=minimum;
    }
    return first;
  }
}

interface Path {
  distance:Float64Array;
  parent:Int32Array;
  index:Int32Array;
}

class Network {
  readonly nodes:Connection[][];

  constructor(size:number,readonly epsilon:number) {
    this.nodes=Array.from({length:size},()=>[]);
  }

  add(from:number,to:number,cap:number,cost:number):Connection {
    const next:Connection={to,cap,cost,back:this.nodes[to].length};
    this.nodes[to].push({to:from,cap:0,cost:-cost,back:this.nodes[from].length});
    this.nodes[from].push(next);
    return next;
  }

  shortest(source:number,potential:Float64Array):Path {
    const distance=new Float64Array(this.nodes.length).fill(Infinity);
    const parent=new Int32Array(this.nodes.length).fill(-1);
    const index=new Int32Array(this.nodes.length).fill(-1);
    const open=new Heap();
    open.push(source,0);
    distance[source]=0;
    while (open.size) {
      const {at,length}=open.pop();
      if (length>distance[at]) continue;
      for (const [i,arc] of this.nodes[at].entries()) {
        if (arc.cap<=this.epsilon) continue;
        const scaled=arc.cost+potential[at]-potential[arc.to];
        need(scaled>=-1e-7,'对偶代价误差超出允许范围');
        const alternative=length+Math.max(0,scaled);
        if (alternative>=distance[arc.to]-1e-11) continue;
        distance[arc.to]=alternative;
        parent[arc.to]=at;
        index[arc.to]=i;
        open.push(arc.to,alternative);
      }
    }
    return {distance,parent,index};
  }

  augment(path:Path,source:number,sink:number,available:number) {
    const backward:{arc:Connection;from:number}[]=[];
    for (let at=sink;at!==source;) {
      const p=path.parent[at];
      if (p<0) return 0;
      const arc=this.nodes[p][path.index[at]];
      backward.push({arc,from:p});
      available=Math.min(available,arc.cap);
      at=p;
    }
    for (const {arc,from} of backward) {
      const inverse=this.nodes[arc.to][arc.back];
      need(inverse.to===from,'路径的逆边不一致');
      arc.cap-=available;
      inverse.cap+=available;
    }
    return available;
  }

  sent(connection:Connection) {
    return this.nodes[connection.to][connection.back].cap;
  }
}

export function minimumCost(problem:Problem,limit:number) {
  const support=activeSupport(problem);
  if (support.state==='infeasible') return support;
  const available=costs(problem);
  const n=support.left.length;
  const m=support.right.length;
  const source=n+m;
  const terminal=source+1;
  const epsilon=Math.max(1e-12,Number.EPSILON*support.total*8);
  const net=new Network(terminal+1,epsilon);
  for (const [i,mass] of support.left.entries()) net.add(source,i,mass,0);
  for (const [j,mass] of support.right.entries()) net.add(n+j,terminal,mass,0);
  const dense=support.active.map(edge=>net.add(edge.from,n+edge.to,support.total+1,available[edge.original]));
  // A zero-cost virtual origin reaches all vertices; the only negative edges
  // before any augmentation run from the source classes to destinations.
  const potentials=new Float64Array(terminal+1);
  for (const e of support.active) potentials[n+e.to]=Math.min(potentials[n+e.to],available[e.original]);
  for (let j=0;j<m;j++) potentials[terminal]=Math.min(potentials[terminal],potentials[n+j]);
  const target=sum(support.left);
  let dispatched=0;
  let steps=0;
  for (;dispatched+epsilon<target&&steps<limit;steps++) {
    const path=net.shortest(source,potentials);
    need(Number.isFinite(path.distance[terminal]),'支撑无法重建完整接续');
    const largest=path.distance.reduce((bound,d)=>Number.isFinite(d)?Math.max(bound,d):bound,0);
    for (let vertex=0;vertex<potentials.length;vertex++) {
      const d=path.distance[vertex];
      potentials[vertex]+=Number.isFinite(d)?d:largest;
    }
    const amount=net.augment(path,source,terminal,target-dispatched);
    need(amount>epsilon,'可行流增广幅度低于输入分辨率');
    dispatched+=amount;
  }
  const done=target-dispatched<=epsilon;
  const rows=support.active.map((edge,i)=>({id:problem.arcs[edge.original].id,value:net.sent(dense[i]),cost:available[edge.original]}));
  const primal=sum(rows.map(row=>row.value*row.cost));
  let violation=0;
  for (const edge of support.active) {
    violation=Math.max(violation,potentials[n+edge.to]-potentials[edge.from]-available[edge.original]);
  }
  // Correct a remaining floating-point violation uniformly on the left.
  const lower=sum(support.right.map((x,j)=>x*potentials[n+j]))-
    sum(support.left.map((x,i)=>x*(potentials[i]+violation)));
  return {
    state:done?'optimal':'budget',
    dispatched,target,steps,
    objective:done?primal:null,
    partialCost:primal,
    lowerBound:done?lower:null,
    certificateGap:done?Math.max(0,primal-lower):null,
    violation,
    bounded:done,
    routes:rows,
  };
}
