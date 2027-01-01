// Compare results with an independent plan, not only their self-reported count.
import { readFileSync } from 'node:fs';
const plan = JSON.parse(readFileSync(new URL('../tests/browser/cases.json', import.meta.url), 'utf8'));
export const requiredBrowserCases = Object.freeze([...plan.required]);
if (!requiredBrowserCases.length || new Set(requiredBrowserCases).size !== requiredBrowserCases.length) throw new Error('Invalid browser case manifest');
export function validateBrowserResult(result) {
  if (!result || result.passed !== true || result.failures !== 0 || !Number.isInteger(result.total) || result.total < 1
      || !Array.isArray(result.cases) || result.cases.length !== result.total
      || result.cases.some(row => row.passed !== true || typeof row.name !== 'string' || !row.name.trim())
      || new Set(result.cases.map(row => row.name)).size !== result.total
      || result.total !== requiredBrowserCases.length
      || requiredBrowserCases.some(name => !result.cases.some(row => row.name === name))) {
    const failed = Array.isArray(result?.cases) ? result.cases.filter(row => row?.passed !== true) : [];
    throw new Error('Browser suite failed, incomplete or malformed' + (failed.length ? ': ' + JSON.stringify(failed) : ''));
  }
  return result;
}
