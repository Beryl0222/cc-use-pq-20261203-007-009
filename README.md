# 货箱接续软分配算子

这套 TypeScript 算子用来试算到达批次和接续班次的分配，给出指定边际和代价下的货量估计、目标灵敏度及可回查制品。示例使用虚构批次，输出是连续货量估计。

## 运行

```sh
npm run build
npm start -- solve examples/transfer.json /tmp/transfer.json
npm start -- verify /tmp/transfer.json
npm start -- direction examples/transfer.json examples/direction.json /tmp/transfer-direction.json
npm test
npm run acceptance
```

输入有 `left`、`right`、`arcs`、`features`、`coefficients`、`temperature` 及算例名称。两侧同名编号可用，连接编号在算例内唯一，连接两端组合不重复。只在清单的边上分配。每边代价等于基础代价与特征点积之和；最小化运输代价与熵代价之和，输出记为正值的势以温度缩放。两侧边际按各自相对误差一同核对；小于一单位的边际使用绝对误差。非零输入量最少万分之一单位。结果依稳定编号排序，方向向量也按连接编号的升序。

先通过二部流找能满足边际的可行支撑。结构零与边际为零分别报告。样本中可能有结构零上的较低代价，较低的代价仍无法挪用其他必要的货量。过大的代价差可能让实际正支撑在浮点结果中下溢，此状态保留边际诊断，无法提供有保证的梯度。

`rules` 可提供 `sweeps`、`tolerance`、`visits`、`checkEvery`。一次双侧扫描计四遍数值边访问，包括计算各侧对数和的最大值与指数累加。一项边量核对计一遍。结构预检、报告汇总和参数校对无需占用此数值预算；一般规模受输入上限约束。`checkpoint RUN OUTPUT` 导出断点，请把生成的文件作为下一次 `solve` 的第四个参数，同时提供新运行选项。断点只属于完全相同的边际、允许连接、代价和温度。

## 分析与核对

- `compare` 比较两个已验算的分配制品。连接编号相同但两端变化时单列。
- `audit` 查看分量边际、结构零、数值预算及方向资格。`range` 接受 `{"arcs":["ax"]}`，返回逐条边在可行域的各自上下界。
- `direction` 比较成本方向解析结果、有限差分与转置内积。接收 `costDirection` 及可选的 `seed`、`step`、`solve`、`linear`。
- `adjoint` 接收 `seed` 及可选的 `solve`、`linear`，返回连接及特征方向。被约束抵消的公共特征方向为零。
- `fit` 接收 `observations` 数组，每项含 `arc`、`value`、`weight`，可同时指定系数界限、正则、步长和求解次数。断点可以继续迭代。更改观测或者代价基线后重新拟合。
- `observations` 和 `identify` 接收 `probes`，每条有 `name`、`arcs`、`measured`、`variance`。读数可以缺省成 `null`。共同边的读数在偏差报告中单列，辨识以给定有效观测额外报告局部雅可比的秩。
- `price` 对照不带熵的最小运输代价，核对温度变化的边量响应。`trace` 接受 `low`、`high`、`points`。
- `closures` 接收若干带名称的断边组，分别从相同的未执行计划重新求解。`frontier` 批量比较参数；`select` 对每组结果应用调用方的上下界后保留互不压倒的候选。
- `batch` 在一次可控预算下顺次处理多个独立算例。用 `npm start -- help` 查看所有参数。

### 两级批次与可展开组（`rollup` / `expand`）

计划端把多趟小班次临时合成一条时，`rollup` 在节点已有的 `group` 上构造可展开的两级结构：组节点货量是成员真实货量之和，组连接只汇总真实存在的明细边。聚合前后都用 Kahan 求和核对两侧守恒（`conservation` 的各 `delta` 必须为零）。每个组对（block）带一份可回查证据：

- `verdict`：`direct` 表示成员在正货量节点间完全可替代且代价差不超过 `costTolerance`，组级结果可直接提升回明细；`refine-support` 表示存在隐蔽禁配（`forbiddenPairs` 逐条点名缺失的 `from→to`）；`refine-cost` 表示成员可替代但代价差超过容差（给出 `costSpread`）。后两类保留为仍需精化的组，并说明是支撑还是代价差使其无法直接使用。
- `capacity` 在**真实明细网络**上以成员货量为节点容量做最大流，给出该组对真正可实现的组量；达不到完整组目标时 `shortageCut` 给出割证书（来源、目的地、缺口）。组级求解的每条 `plan.flows` 同时附上 `capacity` 与 `fitsCapacity`，数值合理但拆回原班次无法履约的组量不会被隐瞒。
- `fingerprint` 覆盖该组的成员、明细边、代价和容差。再次算时传 `previous` 与 `changedArcs`（或置 `groupingChanged`），`reuse` 核定哪些证据仍可独立复用：改一条明细边只作废含该边的组，改分组规则则全部作废，未触碰且指纹一致的组保留 `reusable=true`。

`expand` 接收调用方的组级目标量，先在真实班次上完整求解明细问题，再逐条核对目标量：容量内的 `direct` 组可直接落地；需精化的组按 `support` 或 `cost-gap` 标记，超容量目标标 `blocked`。展开后再次在真实班次上核对两侧守恒（`marginResidual`）与每组明细合计（`blockTotals`）。

只给组级目标权重时（请求中的 `weights`，可带 `low/high` 有效区间），权重只加到该组**真正可达**的明细边上，禁配或不可达边保持零而不会被平均摊到；声明区间上界超过 `capacity` 的权重被拒绝并记入 `rejected`。`direction:true` 时在明细母图上计算约束方向，并把每条明细方向按组对汇总回 `groupResponse`，可直接对照实际组量与明细方向。

```sh
npm start -- rollup examples/rollup.json examples/rollup-request.json /tmp/rolled.json
npm start -- expand examples/rollup.json /tmp/expand-request.json /tmp/detail.json
```

示例 `examples/rollup.json` 中 `B:R` 组成员完全可替代（其中一条边代价更高，用于演示代价差），`A:P` 组藏有一条隐蔽禁配 `a1→q`，但母图整体仍可行。

核心入口也可通过 `artifact/run`、`support/prepare` 和 `numeric/adjoint` 独立调用，数值求解只依赖本地数据。
