import test from 'node:test';
import assert from 'node:assert/strict';
import { requiredBrowserCases, validateBrowserResult } from '../scripts/browser-result.mjs';
const complete = () => ({ passed: true, failures: 0, total: requiredBrowserCases.length, cases: requiredBrowserCases.map(name => ({ name, passed: true })) });
test('browser gate accepts a complete successful set of distinct scenarios', () => {
  const value = complete(); assert.equal(validateBrowserResult(value), value);
});
test('browser gate refuses failed, empty, truncated, duplicated or malformed results', () => {
  for (const value of [null, {}, { ...complete(), passed: false }, { ...complete(), failures: 1 },
      { ...complete(), total: 0, cases: [] }, { ...complete(), cases: [complete().cases[0]] },
      { ...complete(), cases: [complete().cases[0], complete().cases[0]] },
      { ...complete(), cases: [{ name: 'fixture:confirm', passed: false }, complete().cases[1]] },
      { passed: true, failures: 0, total: 1, cases: [complete().cases[0]] },
      { ...complete(), cases: [...complete().cases.slice(1), { name: 'unexpected extra case', passed: true }] }]) {
    assert.throws(() => validateBrowserResult(value), /failed, incomplete or malformed/);
  }
});
