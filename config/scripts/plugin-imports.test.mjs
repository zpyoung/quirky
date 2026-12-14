import { globSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

for (const file of globSync('plugins/*/import.test.mjs')) {
  test(`${file} runs outside the checkout without host dependencies`, () => {
    const isolated = mkdtempSync(join(tmpdir(), 'plugin-import-'))
    try {
      cpSync(dirname(file), isolated, {
        recursive: true,
        filter: (path) => !/(^|\/)(node_modules|\.quirky|sdk)$/.test(path)
      })
      const run = spawnSync('node', ['--test', 'import.test.mjs'], {
        cwd: isolated,
        encoding: 'utf8',
        timeout: 45000
      })
      expect(run.status, run.error?.message ?? run.stdout + run.stderr).toBe(0)
    } finally {
      rmSync(isolated, { force: true, recursive: true })
    }
  }, 60000)
}
