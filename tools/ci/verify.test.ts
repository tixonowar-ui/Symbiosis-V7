import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { verify } from './verify.js';

const sha = 'a'.repeat(40);
const tree = 'b'.repeat(40);
const output = { checked: 'success', sha, tree };
const job = { result: 'success', outputs: output };
const run = { ...job, outputs: { ...output, tests: '17' } };
const needs = { vitest: run, e2e: run, markers: job, size: job };
const env = { CHECKS: JSON.stringify(needs), GITHUB_SHA: sha };

describe('required verify job', () => {
  it('accepts four successful checks on one commit and tree', () => {
    expect(() => verify(['aggregate'], env)).not.toThrow();
  });

  it.each(Object.keys(needs))('requires the job, step and checkout for %s', (name) => {
    const check = (replacement: unknown) =>
      verify(['aggregate'], { ...env, CHECKS: JSON.stringify({ ...needs, [name]: replacement }) });
    const checkOutput = (fields: object) =>
      check({ ...run, outputs: { ...run.outputs, ...fields } });
    expect(() => check(undefined)).toThrow();
    expect(() => check({ result: 'success' })).toThrow();
    for (const result of ['failure', 'cancelled', 'skipped', '', undefined]) {
      expect(() => check({ ...run, result })).toThrow();
      expect(() => checkOutput({ checked: result })).toThrow();
    }
    for (const invalid of ['', undefined, 'ABC', 'c'.repeat(40)]) {
      expect(() => checkOutput({ sha: invalid })).toThrow();
      expect(() => checkOutput({ tree: invalid })).toThrow();
    }
  });

  it.each(['vitest', 'e2e'])('requires a canonical positive %s count', (name) => {
    for (const tests of [undefined, 1, '', '0', '-1', '+1', '01', '1.0', '1e2', '1\n']) {
      const bad = { ...run, outputs: { ...output, tests } };
      const CHECKS = JSON.stringify({ ...needs, [name]: bad });
      expect(() => verify(['aggregate'], { ...env, CHECKS })).toThrow();
    }
  });

  it('rejects extra jobs, malformed inputs and missing evidence', () => {
    for (const GITHUB_SHA of ['', undefined, sha.toUpperCase()])
      expect(() => verify(['aggregate'], { ...env, GITHUB_SHA })).toThrow();
    const extra = JSON.stringify({ ...needs, other: job });
    for (const CHECKS of [undefined, '', '{', '[]', 'null', extra])
      expect(() => verify(['aggregate'], { ...env, CHECKS })).toThrow();
  });
});

const assertion = { status: 'passed', failureMessages: [] };
const file = { status: 'passed', message: '', assertionResults: [assertion] };
const unit = {
  success: true,
  numTotalTestSuites: 2,
  numPassedTestSuites: 2,
  numFailedTestSuites: 0,
  numPendingTestSuites: 0,
  numTotalTests: 1,
  numPassedTests: 1,
  numPendingTests: 0,
  numTodoTests: 0,
  numFailedTests: 0,
  testResults: [file],
};
const passed = { status: 'passed', retry: 0, errors: [] };
const failed = { status: 'failed', retry: 0, errors: [{ message: 'first attempt' }] };
const retry = { ...passed, retry: 1 };
const clean = { status: 'expected', expectedStatus: 'passed', results: [passed] };
const flaky = { ...clean, status: 'flaky', results: [failed, retry] };
const stats = { expected: 1, flaky: 0, skipped: 0, unexpected: 0 };
function browser(...tests: unknown[]) {
  const child = { specs: [{ ok: true, tests }] };
  return { errors: [], stats, suites: [{ specs: [], suites: [child] }] };
}

function checkReport(mode: string, value: unknown, count?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-report-'));
  const input = join(dir, 'report.json');
  const GITHUB_OUTPUT = join(dir, 'output');
  try {
    writeFileSync(input, typeof value === 'string' ? value : JSON.stringify(value));
    const read = () => verify([mode, input], { GITHUB_OUTPUT });
    if (count === undefined) {
      expect(read).toThrow();
      expect(existsSync(GITHUB_OUTPUT)).toBe(false);
    } else {
      read();
      expect(readFileSync(GITHUB_OUTPUT, 'utf8')).toBe(`tests=${count}\n`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('runner reports', () => {
  it('counts nested Vitest suites by assertion and Playwright retries by test', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      checkReport('vitest', unit, 1);
      checkReport('e2e', browser(clean), 1);
      checkReport('e2e', { ...browser(flaky), stats: { ...stats, expected: 0, flaky: 1 } }, 1);
      for (const status of ['failed', 'timedOut']) {
        const test = { ...flaky, results: [{ ...failed, status }, retry] };
        const value = { ...browser(clean, test), stats: { ...stats, flaky: 1 } };
        checkReport('e2e', value, 2);
        expect(log).toHaveBeenLastCalledWith('e2e tests=2 flaky=1');
      }
    } finally {
      log.mockRestore();
    }
  });

  it.each(['vitest', 'e2e'])('rejects invalid %s input', (mode) => {
    for (const value of ['', '{', null, [], {}, { success: true }]) checkReport(mode, value);
    expect(() => verify([mode], {})).toThrow();
    expect(() => verify([mode, 'missing-report.json'], {})).toThrow('Missing GITHUB_OUTPUT');
  });

  it('rejects empty or incomplete Vitest files even with a green summary', () => {
    for (const fields of [
      { success: false },
      { numTotalTests: 0, numPassedTests: 0, testResults: [] },
      { numTotalTests: 2 },
      { numPassedTests: 0 },
      { numFailedTestSuites: 1 },
      { numPendingTestSuites: 1 },
      { numPassedTestSuites: 1 },
      { numFailedTests: 1 },
      { numTodoTests: 1 },
      { numPendingTests: 1 },
      { testResults: [{ ...file, status: 'failed' }] },
      { testResults: [{ ...file, message: 'hook failed' }] },
      { testResults: [{ ...file, assertionResults: [] }] },
    ]) {
      checkReport('vitest', { ...unit, ...fields });
    }
    for (const status of ['failed', 'skipped', 'pending', 'todo']) {
      const bad = { ...file, assertionResults: [{ ...assertion, status }] };
      checkReport('vitest', { ...unit, testResults: [bad] });
    }
  });

  it('rejects empty, skipped, unexpected or inconsistent Playwright results', () => {
    for (const fields of [
      { suites: [], stats: { ...stats, expected: 0 } },
      { errors: [{ message: 'worker failure' }] },
      { stats: { ...stats, expected: 2 } },
      { stats: { ...stats, unexpected: 1 } },
      { stats: { ...stats, skipped: 1 } },
      { stats: { ...stats, expected: 0, flaky: 1 } },
    ]) {
      checkReport('e2e', { ...browser(clean), ...fields });
    }
    for (const test of [
      { ...clean, status: 'skipped' },
      { ...clean, status: 'unexpected' },
      { ...clean, expectedStatus: 'failed' },
      { ...clean, results: [] },
      { ...clean, results: [failed] },
      { ...clean, results: [{ ...passed, errors: failed.errors }] },
      { ...clean, results: [failed, retry] },
    ]) {
      checkReport('e2e', browser(test));
    }
    for (const results of [
      [passed, retry],
      [failed, passed],
      [{ ...failed, errors: undefined }, retry],
      [failed, { ...failed, retry: 1 }],
      [{ ...failed, status: 'interrupted' }, retry],
      [failed, failed, retry],
    ]) {
      const suite = browser({ ...flaky, results });
      checkReport('e2e', { ...suite, stats: { ...stats, expected: 0, flaky: 1 } });
    }
  });
});
