import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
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
