/**
 * Rules-of-hooks guard (no eslint in this app). On Sep 23 a `useState` added below an early
 * `return <Loading/>` crashed the job page in production for ~15 minutes (blank screen).
 * Heuristic that fits this codebase's formatting: inside each top-level `function Name(`
 * component, statements at exactly two-space indent are the component's top level; once one of
 * them is a `return` (or `if (…) return …`), no `useXxx(` call may appear at that level after it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : [];
  });
}

const ROOT = fileURLToPath(new URL('../src', import.meta.url));

test('no hook is called after an early return in a component', () => {
  const problems: string[] = [];
  for (const file of files(ROOT)) {
    const lines = readFileSync(file, 'utf8').split('\n');
    let inComponent = false;
    let returned = -1;
    lines.forEach((line, i) => {
      if (/^(export (default )?)?function [A-Z]\w*\(/.test(line)) { inComponent = true; returned = -1; return; }
      if (/^\}/.test(line)) { inComponent = false; return; }
      if (!inComponent) return;
      if (/^ {2}(if \(.*\) )?return\b/.test(line)) { if (returned < 0) returned = i; return; }
      if (returned >= 0 && /^ {2}(const|let|void)?[^/]*\buse[A-Z]\w*(<[^>]*>)?\(/.test(line)) {
        problems.push(`${file.replace(ROOT, 'src')}:${i + 1} hook after the early return at line ${returned + 1}`);
      }
    });
  }
  assert.deepEqual(problems, []);
});
