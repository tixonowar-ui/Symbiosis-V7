import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';

type Row = Record<string, unknown>;
type Env = Readonly<Record<string, string | undefined>>;

function object(value: unknown): Row {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), 'Expected object');
  return value as Row;
}

function rows(value: unknown): Row[] {
  assert(Array.isArray(value), 'Expected an array');
  return value.map(object);
}

function empty(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

function vitest(report: Row) {
  const files = rows(report.testResults);
  // Vitest counts nested suites too, but lists assertion results once per file.
  const suites = report.numTotalTestSuites;
  assert(
    report.success === true &&
      typeof suites === 'number' &&
      Number.isSafeInteger(suites) &&
      suites >= files.length &&
      report.numPassedTestSuites === suites &&
      report.numFailedTestSuites === 0 &&
      report.numPendingTestSuites === 0,
    'Invalid or incomplete Vitest suites',
  );
  let tests = 0;
  for (const file of files) {
    const cases = rows(file.assertionResults);
    assert(file.status === 'passed' && file.message === '' && cases.length, 'Invalid Vitest file');
    for (const test of cases) {
      assert(
        test.status === 'passed' && empty(test.failureMessages),
        'Vitest assertion failed or skipped',
      );
      tests++;
    }
  }
  assert(
    tests > 0 &&
      report.numTotalTests === tests &&
      report.numPassedTests === tests &&
      report.numPendingTests === 0 &&
      report.numTodoTests === 0 &&
      report.numFailedTests === 0,
    'Invalid or empty Vitest totals',
  );
  return { tests, flaky: 0 };
}

function wasFlaky(test: Row): boolean {
  const attempts = rows(test.results);
  // CI allows one retry. Count the test once and preserve the failed attempt.
  const retry = test.status === 'flaky' ? 1 : 0;
  if (retry) {
    const first = attempts[0];
    assert(
      first?.retry === 0 &&
        (first.status === 'failed' || first.status === 'timedOut') &&
        Array.isArray(first.errors),
      'Invalid first Playwright attempt',
    );
  } else {
    assert(test.status === 'expected', 'Unexpected or skipped Playwright test');
  }
  const last = attempts[retry];
  assert(
    test.expectedStatus === 'passed' &&
      attempts.length === retry + 1 &&
      last?.retry === retry &&
      last.status === 'passed' &&
      last.error === undefined &&
      empty(last.errors),
    'Missing or unsuccessful Playwright attempt',
  );
  return retry === 1;
}

function playwright(report: Row) {
  const stats = object(report.stats);
  assert(empty(report.errors), 'Playwright reported global errors');
  let tests = 0;
  let flaky = 0;
  function visit(suites: unknown): void {
    for (const suite of rows(suites)) {
      const before = tests;
      for (const spec of rows(suite.specs)) {
        const cases = rows(spec.tests);
        assert(spec.ok === true && cases.length, 'Failed or empty Playwright spec');
        for (const test of cases) {
          if (wasFlaky(test)) flaky++;
          tests++;
        }
      }
      if (suite.suites !== undefined) visit(suite.suites);
      assert(tests > before, 'Empty Playwright suite');
    }
  }
  visit(report.suites);
  assert(
    tests > 0 &&
      stats.expected === tests - flaky &&
      stats.flaky === flaky &&
      stats.skipped === 0 &&
      stats.unexpected === 0,
    'Invalid or empty Playwright totals',
  );
  return { tests, flaky };
}

const jobs = ['vitest', 'e2e', 'markers', 'size'];
const oid = /^[0-9a-f]{40}$/;

function aggregate(env: Env): void {
  assert(env.GITHUB_SHA && oid.test(env.GITHUB_SHA), 'Invalid GITHUB_SHA');
  assert(env.CHECKS, 'Missing job results');
  const needs = object(JSON.parse(env.CHECKS));
  assert(Object.keys(needs).length === jobs.length, 'Wrong number of required jobs');
  let tree: string | undefined;
  for (const name of jobs) {
    const job = object(needs[name]);
    assert(job.result === 'success', `${name} did not succeed`);
    const output = object(job.outputs);
    assert(output.checked === 'success', `${name} check did not succeed`);
    assert(output.sha === env.GITHUB_SHA, `${name} used a different commit`);
    assert(typeof output.tree === 'string' && oid.test(output.tree), `${name} has no valid tree`);
    tree ??= output.tree;
    assert(output.tree === tree, `${name} used a different tree`);
    if (name === 'vitest' || name === 'e2e') {
      assert(
        typeof output.tests === 'string' && /^[1-9]\d*$/.test(output.tests),
        `${name} has no valid test count`,
      );
    }
  }
}

export function verify(args: readonly string[], env: Env): void {
  const [mode, path] = args;
  if (mode === 'aggregate' && args.length === 1) return aggregate(env);
  assert((mode === 'vitest' || mode === 'e2e') && path && args.length === 2, 'Invalid arguments');
  assert(env.GITHUB_OUTPUT, 'Missing GITHUB_OUTPUT');
  const report = object(JSON.parse(readFileSync(path, 'utf8')));
  const { tests, flaky } = mode === 'vitest' ? vitest(report) : playwright(report);
  console.log(`${mode} tests=${tests} flaky=${flaky}`);
  appendFileSync(env.GITHUB_OUTPUT, `tests=${tests}\n`);
}

if (import.meta.main) verify(process.argv.slice(2), process.env);
