
export function need(test: unknown, message: string): asserts test {
  if (!test) throw new Error(message);
}

export function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
  label = '对象',
): Record<string, unknown> {
  need(value && typeof value === 'object' && !Array.isArray(value), label + '必须是对象');
  const item = value as Record<string, unknown>;
  for (const field of required) {
    need(Object.hasOwn(item, field), label + '缺少字段 ' + field);
  }
  for (const key of Object.keys(item)) {
    need(required.includes(key) || optional.includes(key), label + '存在未知字段 ' + key);
  }
  return item;
}

export function id(v: unknown, label: string): string {
  need(typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/u.test(v), label + '编号无效');
  return v;
}

export function quantity(v: unknown, low: number, high: number, label: string): number {
  need(typeof v === 'number' && Number.isFinite(v) && v >= low && v <= high, label + '超出范围');
  return Object.is(v, -0) ? 0 : v;
}

export function integer(v: unknown, low: number, high: number, label: string): number {
  const n = quantity(v, low, high, label);
  need(Number.isSafeInteger(n), label + '须为整数');
  return n;
}

export function list<T>(
  input: unknown,
  low: number,
  high: number,
  label: string,
  item: (value: unknown, i: number) => T,
): T[] {
  need(Array.isArray(input) && input.length >= low && input.length <= high, label + '条目数无效');
  return input.map(item);
}

export function distinct<T>(values: T[], key: (v: T) => string, label: string): T[] {
  const used = new Set<string>();
  for (const value of values) {
    const k = key(value);
    need(!used.has(k), label + '出现重复：' + k);
    used.add(k);
  }
  return values;
}

export function vector(input: unknown, size: number, low: number, high: number, label: string): number[] {
  return list(input, size, size, label, (v, i) => quantity(v, low, high, label + '[' + i + ']'));
}

export function sum(input: Iterable<number>): number {
  let total = 0;
  let error = 0;
  for (const value of input) {
    const correction = value - error;
    const next = total + correction;
    error = (next - total) - correction;
    total = next;
  }
  return total;
}

export function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  need(a.length === b.length, '向量大小不符');
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i] * b[i];
  return n;
}

export function maximum(a: Iterable<number>): number {
  let bound = 0;
  for (const x of a) bound = Math.max(bound, Math.abs(x));
  return bound;
}

export function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function oneOf<const T extends string>(v:unknown,set:readonly T[],label:string):T {
  need(typeof v==='string'&&(set as readonly string[]).includes(v),label+'取值无效');
  return v as T;
}
