
interface Arc {
  to: number;
  reverse: number;
  residual: number;
}

export interface Reference {
  from: number;
  offset: number;
}

export class Residual {
  private readonly levels: Int32Array;
  private readonly heads: Int32Array;
  private readonly graph: Arc[][];

  constructor(readonly size: number, readonly epsilon: number) {
    this.graph = Array.from({length:size},() => []);
    this.levels = new Int32Array(size);
    this.heads = new Int32Array(size);
  }

  add(from: number, to: number, capacity: number): Reference {
    const offset = this.graph[from].length;
    const backward = this.graph[to].length;
    this.graph[from].push({to,reverse:backward,residual:capacity});
    this.graph[to].push({to:from,reverse:offset,residual:0});
    return {from,offset};
  }

  sent(edge: Reference): number {
    const arc = this.graph[edge.from][edge.offset];
    return this.graph[arc.to][arc.reverse].residual;
  }

  private layers(source: number): void {
    this.levels.fill(-1);
    this.levels[source] = 0;
    const queue = [source];
    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      for (const arc of this.graph[node]) {
        if (arc.residual > this.epsilon && this.levels[arc.to] < 0) {
          this.levels[arc.to] = this.levels[node] + 1;
          queue.push(arc.to);
        }
      }
    }
  }

  private push(node: number, sink: number, amount: number): number {
    if (node === sink) return amount;
    for (; this.heads[node] < this.graph[node].length; this.heads[node]++) {
      const arc = this.graph[node][this.heads[node]];
      if (arc.residual <= this.epsilon || this.levels[arc.to] !== this.levels[node] + 1) continue;
      const moved = this.push(arc.to,sink,Math.min(amount,arc.residual));
      if (moved > this.epsilon) {
        arc.residual -= moved;
        this.graph[arc.to][arc.reverse].residual += moved;
        return moved;
      }
    }
    return 0;
  }

  solve(source: number, sink: number, desired: number): number {
    let transferred = 0;
    while (desired - transferred > this.epsilon) {
      this.layers(source);
      if (this.levels[sink] < 0) break;
      this.heads.fill(0);
      while (desired - transferred > this.epsilon) {
        const delta = this.push(source,sink,desired-transferred);
        if (delta <= this.epsilon) break;
        transferred += delta;
      }
    }
    this.layers(source);
    return transferred;
  }

  reachable(): boolean[] {
    return Array.from(this.levels,n => n >= 0);
  }
}

export function stronglyConnected(graph: number[][]): Int32Array {
  const reverse: number[][] = graph.map(() => []);
  for (const [u, links] of graph.entries()) {
    for (const v of links) reverse[v].push(u);
  }
  const order: number[] = [];
  const seen = new Uint8Array(graph.length);
  const scan = (u: number) => {
    seen[u] = 1;
    for (const v of graph[u]) if (!seen[v]) scan(v);
    order.push(u);
  };
  for (let u = 0; u < graph.length; u++) if (!seen[u]) scan(u);
  const component = new Int32Array(graph.length).fill(-1);
  const assign = (u: number, number: number) => {
    component[u] = number;
    for (const v of reverse[u]) if (component[v] === -1) assign(v,number);
  };
  let count = 0;
  for (const u of order.reverse()) if (component[u] === -1) assign(u,count++);
  return component;
}
