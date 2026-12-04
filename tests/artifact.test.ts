
import {strict as a} from 'node:assert';
import test from 'node:test';
import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {read,save} from '../src/artifact/files.js';
import {readRules} from '../src/domain/problem.js';
import {fromArtifact,replay,seal} from '../src/artifact/run.js';
import {acceptance,rollupAcceptance} from './acceptance.js';
import {example} from './support.js';

test('实际命令的续算、导数、对比以及重算校验可独立重复', async () => {
  const r=await acceptance();
  a.equal(r.converged,'converged');
  a.ok(r.sweeps>1);
  a.ok(r.residual<1e-9);
  a.equal(r.replayed,true);
});

test('非普通文件和损坏文本不作为有效输入，原存档不被遮盖', async () => {
  const loc=await mkdtemp(join(tmpdir(),'rail-io-'));
  const official=join(loc,'official.json');
  const masquerade=join(loc,'alias.json');
  try {
    await save(official,{digest:'known',version:2});
    await symlink(official,masquerade);
    await a.rejects(read(masquerade),/普通文件/);
    await a.rejects(save(masquerade,{changed:true}),/普通文件/);
    a.deepEqual(await read(official),{digest:'known',version:2});
    a.equal(await readFile(official,'utf8'),'{"digest":"known","version":2}\n');
    await writeFile(official,'{');
    await a.rejects(read(official),/JSON 无法读取/);
  } finally {
    await rm(loc,{recursive:true,force:true});
  }
});

test('不可行诊断也能复验，但它不能当分配结果使用', () => {
  const p=example();
  p.right[0].mass=.5;
  const item=seal(p,readRules());
  a.equal(item.result.state,'infeasible');
  a.equal(replay(item).equal,true);
  a.throws(()=>fromArtifact(item),/可行制品/);
});

test('两级批次的组级证据、展开守恒与禁配判定可经命令行复算', async () => {
  const r=await rollupAcceptance();
  a.equal(r.verdict,'partial');
  a.equal(r.expanded,'expanded');
});
