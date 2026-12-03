
import {createHash} from 'node:crypto';
import {need} from '../domain/validate.js';

type Json = null | string | boolean | number | Json[] | {[key:string]:Json};

function build(value: unknown): Json {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    need(Number.isFinite(value),'非有限数不能进入制品');
    return value;
  }
  if (Array.isArray(value)) return value.map(build);
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return Array.from(value as unknown as ArrayLike<number>,build);
  }
  if (value && typeof value === 'object' &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const out = Object.create(null) as {[key:string]:Json};
    for (const k of Object.keys(value).sort()) out[k] = build((value as Record<string,unknown>)[k]);
    return out;
  }
  throw new TypeError('不支持的制品值');
}

export function canonical(value: unknown): string {
  return JSON.stringify(build(value));
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value),'utf8').digest('hex');
}

export function hashField(value: unknown, label: string): string {
  need(typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value),label + '不是有效指纹');
  return value;
}
