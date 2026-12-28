import type { TSchema } from 'typebox';
import { Errors } from 'typebox/value';

export function describeSchemaErrors(schema: TSchema, input: unknown): string {
  const details = Errors(schema, input).flatMap(({ instancePath, message, params }) => {
    const path = instancePath.split('/').slice(1).map((part, index) => /^\d+$/.test(part)
      ? '[' + part + ']' : (index ? '.' : '') + part.replace(/~1/g, '/').replace(/~0/g, '~')).join('');
    if ('requiredProperties' in params && Array.isArray(params.requiredProperties)) {
      return params.requiredProperties.map(field => (path ? path + '.' : '') + field + ' 缺失');
    }
    return [(path || '$') + ' ' + message];
  });
  return [...new Set(details)].slice(0, 5).join('；');
}

export function validateCriteriaCoverage(items: ReadonlyArray<{ index: number }>, count: number, prefix: string): void {
  const seen = new Set<number>();
  const errors: string[] = [];
  for (const [position, { index }] of items.entries()) {
    const path = 'criteria[' + position + '].index';
    if (index < 0 || index >= count) errors.push(path + '=' + index + ' 越界，有效范围 0–' + (count - 1));
    else if (seen.has(index)) errors.push(path + '=' + index + ' 重复');
    else seen.add(index);
  }
  const missing = Array.from({ length: count }, (_, index) => index).filter(index => !seen.has(index));
  if (missing.length) errors.push('criteria 缺少标准索引 ' + missing.join(', '));
  if (errors.length) throw new Error(prefix + ': ' + errors.join('；'));
}
