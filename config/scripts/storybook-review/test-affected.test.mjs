import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadAffectedStoryFiles } from './test-affected.mjs'

const button = 'config/storybook/UI/Button.stories.tsx'
const input = 'config/storybook/Input.stories.tsx'

let root
let manifest

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'affected-storybook-'))
  manifest = join(root, 'affected.json')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function load(value) {
  await writeFile(manifest, JSON.stringify(value))
  return loadAffectedStoryFiles(root, manifest)
}

async function createStory(file) {
  await mkdir(dirname(join(root, file)), { recursive: true })
  await writeFile(join(root, file), '')
}

describe('affected Storybook runner', () => {
  it('exits without browser tests for an empty manifest', async () => {
    await writeFile(manifest, '[]')
    const script = fileURLToPath(new URL('./test-affected.mjs', import.meta.url))
    const { stdout } = await promisify(execFile)(process.execPath, [script, manifest], {
      timeout: 3000
    })
    expect(stdout).toContain('No affected Storybook files; skipping browser tests.')
  })

  it('audits only the selected files in fresh batches and continues after a failure', async () => {
    const files = Array.from({ length: 25 }, (_, i) => `config/storybook/Story-${i}.stories.tsx`)
    await Promise.all([...files, button].map(createStory))
    await writeFile(manifest, JSON.stringify([...files, files[0]]))
    const script = join(root, 'config/scripts/storybook-review/test-affected.mjs')
    const vitest = join(root, 'node_modules/vitest')
    await Promise.all([
      mkdir(dirname(script), { recursive: true }),
      mkdir(vitest, { recursive: true })
    ])
    await copyFile(fileURLToPath(new URL('./test-affected.mjs', import.meta.url)), script)
    await writeFile(
      join(vitest, 'package.json'),
      JSON.stringify({ type: 'module', exports: { './node': './node.mjs' } })
    )
    await writeFile(
      join(vitest, 'node.mjs'),
      `
        import { resolve } from 'node:path'
        export async function createVitest() {
          return {
            globTestSpecifications: async () => ${JSON.stringify([...files, button])}.map(file => ({
              moduleId: resolve(file)
            })),
            standalone: async () => {},
            close: async () => {},
            async runTestSpecifications(specs) {
              const files = specs.map(({ moduleId }) => moduleId.slice(process.cwd().length + 1))
              console.log('BATCH ' + JSON.stringify({ pid: process.pid, files }))
              return {
                testModules: files.map(file => ({
                  ok: () => file !== ${JSON.stringify(files[0])},
                  children: { allTests: () => [{
                    meta: () => ({
                      storyId: file,
                      reports: [{
                        type: 'a11y',
                        status: file === ${JSON.stringify(files[24])} ? 'warning' : 'passed',
                        result: { violations: [{ id: 'contrast', help: 'Increase contrast',
                          nodes: [{ target: ['.label'] }] }] }
                      }]
                    })
                  }] }
                })),
                unhandledErrors: []
              }
            }
          }
        }
      `
    )

    const run = () => promisify(execFile)(process.execPath, [script, manifest], { timeout: 3000 })
    const result = await run().catch((error) => error)
    expect(result.code).toBe(1)
    const batches = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('BATCH '))
      .map((line) => JSON.parse(line.slice(6)))
    expect(batches.map((batch) => batch.files)).toEqual([
      files.slice(0, 12),
      files.slice(12, 24),
      files.slice(24)
    ])
    expect(new Set(batches.map((batch) => batch.pid)).size).toBe(3)
    expect(result.stdout).toContain(
      'Storybook accessibility: 25 audits recorded, 1 warning violations.'
    )
    expect(result.stderr).toContain(
      `Accessibility warning: ${files[24]}: contrast — Increase contrast (.label)`
    )

    const undiscovered = 'config/storybook/Undiscovered.stories.tsx'
    await createStory(undiscovered)
    await writeFile(manifest, JSON.stringify([undiscovered]))
    await expect(run()).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining(`Vitest did not discover affected stories: ${undiscovered}`),
      stdout: expect.not.stringContaining('BATCH ')
    })
  })
})

describe('loadAffectedStoryFiles', () => {
  it('returns unique existing story files in manifest order', async () => {
    await createStory(button)
    await createStory(input)
    await expect(load([button, input, button])).resolves.toEqual([button, input])
  })

  it('rejects a manifest that is not an array', async () => {
    await expect(load({ files: [] })).rejects.toThrow('expected an array')
  })

  it.each([
    null,
    '/config/storybook/Input.stories.tsx',
    './config/storybook/Input.stories.tsx',
    'config/storybook/../storybook/Input.stories.tsx',
    'config/storybook/./Input.stories.tsx',
    'config/storybook//Input.stories.tsx',
    'config/storybook/UI\\Input.stories.tsx',
    'config/storybook/UI\u0000Input.stories.tsx',
    'config/storybook-other/Input.stories.tsx',
    'src/Input.stories.tsx',
    'config/storybook/Input.tsx'
  ])('rejects invalid story path %j', async (file) => {
    await expect(load([file])).rejects.toThrow('Invalid affected story path')
  })

  it('rejects a story missing from the head checkout', async () => {
    await expect(load([input])).rejects.toThrow(input)
  })

  it('rejects directories even when named like stories', async () => {
    await mkdir(join(root, input), { recursive: true })
    await expect(load([input])).rejects.toThrow('Expected an existing regular story file')
  })

  it('rejects a symlink out of the catalog', async () => {
    const outside = 'src/Input.stories.tsx'
    await createStory(outside)
    await mkdir(dirname(join(root, input)), { recursive: true })
    await symlink(join(root, outside), join(root, input))
    await expect(load([input])).rejects.toThrow('Expected an existing regular story file')
  })
})
