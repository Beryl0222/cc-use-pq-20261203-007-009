
import {randomUUID} from 'node:crypto';
import {lstat, open, readFile, rename, unlink} from 'node:fs/promises';
import {basename,dirname,resolve} from 'node:path';
import {canonical} from './canonical.js';
import {need} from '../domain/validate.js';

const maximum = 24*1024*1024;

function code(error:unknown):string|undefined {
  return typeof error==='object' && error!==null && 'code' in error ? String(error.code) : undefined;
}

export async function read(path:string):Promise<unknown> {
  const stat=await lstat(path);
  need(stat.isFile()&&stat.size<=maximum,'输入应为普通文件且不超过 24 MiB');
  const data=await readFile(path);
  need(data.length<=maximum,'读取期间文件超过限制');
  try {
    return JSON.parse(data.toString('utf8'));
  } catch (error) {
    throw new Error('JSON 无法读取：'+basename(path),{cause:error});
  }
}

export async function save(path:string,data:unknown) {
  const target=resolve(path);
  const previous=await lstat(target).catch(error=>{
    if (code(error)!=='ENOENT') throw error;
    return null;
  });
  need(!previous || previous.isFile(),'输出应为普通文件');
  const contents=Buffer.from(canonical(data)+'\n');
  need(contents.length<=maximum,'输出超过 24 MiB');
  const tmp=resolve(dirname(target),'.'+basename(target)+'.'+randomUUID()+'.tmp');
  const descriptor=await open(tmp,'wx',0o600);
  try {
    try {
      await descriptor.writeFile(contents);
      await descriptor.sync();
    } finally {
      await descriptor.close();
    }
    await rename(tmp,target);
  } catch (error) {
    await unlink(tmp).catch(cause=>{if (code(cause)!=='ENOENT') throw cause;});
    throw error;
  }
}

export function distinguish(destination:string,...inputs:(string|undefined)[]) {
  need(!inputs.some(v=>v!==undefined&&resolve(v)===resolve(destination)), '输出路径不能覆盖输入');
}
