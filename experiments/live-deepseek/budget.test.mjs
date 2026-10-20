import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scopedTotal, budgetAllows } from './live-budget.mjs';

// No startLiveSuite, credentials, HTTP requests, or filesystem writes in this proof.
const scope = 'post-fix-independent-150k-20261020';
test('真实入口固定传入独立scope与150000，不使用旧250000默认值', () => {
  for (const file of ['./post-fix.mjs', './post-fix-controls.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(source, /startLiveSuite\('post-fix-(?:independent|controls)',\s*\{\s*budgetScope:\s*'post-fix-independent-150k-20261020',\s*budget:\s*150000\s*\}\)/);
  }
});
test('旧额度与其他scope不占用本轮额度，相同scope重试仍累计', () => {
  const reports = [
    { ledger: [{ charged: 249906 }] },
    { budgetScope: 'other', ledger: [{ charged: 50000 }] },
    { budgetScope: scope, ledger: [{ charged: 149999 }] },
  ];
  assert.equal(scopedTotal(reports, scope), 149999);
  assert.equal(scopedTotal([...reports, { budgetScope: scope, ledger: [{ charged: 2 }] }], scope), 150001);
});
test('150000边界发送前拒绝，不允许额外一个token', () => {
  assert.equal(budgetAllows(0, 150000, 150000), true);
  assert.equal(budgetAllows(149999, 2, 150000), false);
  assert.equal(budgetAllows(150000, 1, 150000), false);
  assert.equal(budgetAllows(Number.NaN, 1, 150000), false);
});
test('已有usage按输入输出结算，缺回执保留整个预留', () => {
  assert.equal(scopedTotal([{ budgetScope: scope, ledger: [
    { charged: 9000, usage: { prompt_tokens: 100, completion_tokens: 20 } },
    { charged: 8000 },
  ] }], scope), 8120);
});
test('真实fetch路径先读取指定scope，再执行额度检查，最后才发送', () => {
  const source = readFileSync(new URL('./live-budget.mjs', import.meta.url), 'utf8');
  const charge = source.indexOf('const chargedBefore = cumulative(ctx.budgetScope)');
  const guard = source.indexOf('if (!budgetAllows(chargedBefore, reservation, ctx.budget))');
  const dispatch = source.indexOf('await fetchOriginal(resource');
  assert.ok(charge >= 0 && guard > charge && dispatch > guard);
});
