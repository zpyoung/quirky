import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const storyRoot = 'config/storybook/'

export async function loadAffectedStoryFiles(root, manifest) {
  const paths = JSON.parse(await readFile(manifest, 'utf8'))
  if (!Array.isArray(paths)) {
    throw new Error(`Invalid affected story manifest ${manifest}: expected an array`)
  }

  const files = new Set()
  for (const file of paths) {
    if (
      typeof file !== 'string' ||
      !file.startsWith(storyRoot) ||
      !file.endsWith('.stories.tsx') ||
      /[\\\p{Cc}]/u.test(file) ||
      file.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
    ) {
      throw new Error(`Invalid affected story path: ${JSON.stringify(file)}`)
    }
    files.add(file)
  }

  if (files.size > 0) {
    const canonicalRoot = await realpath(root)
    for (const file of files) {
      const path = join(canonicalRoot, file)
      const canonicalPath = await realpath(path).catch((error) => {
        throw new Error(`Cannot resolve affected story file ${file}: ${error.message}`, {
          cause: error
        })
      })
      if (canonicalPath !== path || !(await stat(path)).isFile()) {
        throw new Error(`Expected an existing regular story file: ${file}`)
      }
    }
  }
  return [...files]
}

function reportAccessibility(testModules) {
  let audits = 0
  let warnings = 0
  for (const module of testModules) {
    for (const test of module.children.allTests()) {
      for (const report of test.meta().reports ?? []) {
        if (report.type !== 'a11y') {
          continue
        }
        audits++
        if (report.status !== 'warning') {
          continue
        }
        const violations = report.result.violations
        warnings += violations.length
        // The addon's default `todo` reports are recorded in task metadata, not printed by Vitest.
        for (const violation of violations) {
          const targets = violation.nodes.map((node) => node.target.join(' ')).join('; ')
          console.warn(
            `Accessibility warning: ${test.meta().storyId ?? test.fullName}: ${violation.id} — ${violation.help} (${targets})`
          )
        }
      }
    }
  }
  console.log(`Storybook accessibility: ${audits} audits recorded, ${warnings} warning violations.`)
}

async function testAffected(manifest) {
  const files = await loadAffectedStoryFiles(repoRoot, manifest)
  if (files.length === 0) {
    console.log('No affected Storybook files; skipping browser tests.')
    return
  }

  process.chdir(repoRoot)
  process.env.TEST = 'true'
  process.env.VITEST = 'true'
  process.env.NODE_ENV ??= 'test'
  const { createVitest } = await import('vitest/node')
  const vitest = await createVitest({ config: 'config/storybook/vitest.config.ts', watch: false })
  try {
    const discovered = await vitest.globTestSpecifications()
    const requested = new Set(files.map((file) => resolve(file)))
    const specs = discovered.filter(({ moduleId }) => requested.has(moduleId))
    for (const { moduleId } of specs) {
      requested.delete(moduleId)
    }
    if (requested.size > 0) {
      const missing = files.filter((file) => requested.has(resolve(file)))
      throw new Error(`Vitest did not discover affected stories: ${missing.join(', ')}`)
    }
    await vitest.standalone()
    const { testModules, unhandledErrors } = await vitest.runTestSpecifications(specs)
    reportAccessibility(testModules)
    if (testModules.some((module) => !module.ok()) || unhandledErrors.length > 0) {
      process.exitCode = 1
    }
  } finally {
    await vitest.close()
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) {
      throw new Error(
        'Usage: node config/scripts/storybook-review/test-affected.mjs <affected.json>'
      )
    }
    await testAffected(resolve(process.argv[2]))
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
