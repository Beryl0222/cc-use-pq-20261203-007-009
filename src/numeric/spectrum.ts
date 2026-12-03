
import {dot,maximum,need} from '../domain/validate.js';

interface Axis {
  value:number;
  vector:number[];
}

function rotation(m:number[][],q:number[][],i:number,j:number) {
  const cross=m[i][j];
  const gap=m[j][j]-m[i][i];
  const half=Math.atan2(2*cross,gap)/2;
  const c=Math.cos(half);
  const s=Math.sin(half);
  const a=m[i][i],b=m[j][j];
  m[i][i]=c*c*a-2*s*c*cross+s*s*b;
  m[j][j]=s*s*a+2*s*c*cross+c*c*b;
  m[i][j]=m[j][i]=0;
  for (let k=0;k<m.length;k++) {
    if (k!==i&&k!==j) {
      const x=m[k][i],y=m[k][j];
      m[k][i]=m[i][k]=c*x-s*y;
      m[k][j]=m[j][k]=s*x+c*y;
    }
    const x=q[k][i],y=q[k][j];
    q[k][i]=c*x-s*y;
    q[k][j]=s*x+c*y;
  }
}

export function gramSpectrum(rows:number[][],columns:number,relative:number) {
  need(rows.every(row=>row.length===columns),'观测雅可比维数不一致');
  const columnVectors=Array.from({length:columns},(_,i)=>rows.map(row=>row[i]));
  const estimate=columnVectors.map(a=>columnVectors.map(b=>dot(a,b)));
  const m=estimate.map(row=>row.slice());
  const q=Array.from({length:columns},(_,i)=>Array.from({length:columns},(_,j)=>i===j?1:0 as number));
  const scale=maximum(m.flat());
  const minimum=Math.max(1e-30,scale*1e-14);
  let settled=columns<2;
  let steps=0;
  for (;steps<columns*columns*60;steps++) {
    let at=-1,next=-1,largest=0;
    for (let i=0;i<columns;i++) {
      for (let j=i+1;j<columns;j++) {
        const candidate=Math.abs(m[i][j]);
        if (candidate>largest) {
          at=i;
          next=j;
          largest=candidate;
        }
      }
    }
    if (largest<=minimum) {
      settled=true;
      break;
    }
    rotation(m,q,at,next);
  }
  const axes:Axis[]=m.map((row,i)=>{
    const vector=q.map(row=>row[i]);
    const pivot=vector.reduce((largest,v,j)=>Math.abs(v)>Math.abs(vector[largest])?j:largest,0);
    return {value:Math.max(0,row[i]),vector:vector[pivot]<0?vector.map(v=>-v):vector};
  }).sort((a,b)=>b.value-a.value);
  const largest=axes[0]?.value??0;
  const cutoff=largest*relative;
  let residual=0;
  for (const axis of axes) {
    residual=Math.max(residual,maximum(estimate.map((row,j)=>dot(row,axis.vector)-axis.value*axis.vector[j])));
  }
  return {
    settled,steps,axes,largest,cutoff,
    rank:settled?axes.filter(a=>a.value>cutoff).length:null,
    residual,
  };
}
