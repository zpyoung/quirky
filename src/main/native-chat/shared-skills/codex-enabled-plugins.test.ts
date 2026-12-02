import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readEnabledCodexPlugins } from './codex-enabled-plugins'

const created: string[] = []

async function codexHomeWith(config: string | null): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'quirky-codex-plugins-'))
  created.push(home)
  if (config !== null) {
    await writeFile(join(home, 'config.toml'), config, 'utf8')
  }
  return home
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('readEnabledCodexPlugins', () => {
  it('lists only the plugins whose table says enabled = true', async () => {
    const home = await codexHomeWith(`
model = "gpt-5"

[plugins."review@market"]
enabled = true

[plugins."lint@market"]
enabled = false

[plugins."idle@market"]
note = "no enabled key"

[plugins."strict@market"]
enabled = "true"
`)
    expect([...(await readEnabledCodexPlugins(home))]).toEqual(['review@market'])
  })

  it('reads a config that has no plugins table as none enabled', async () => {
    expect((await readEnabledCodexPlugins(await codexHomeWith('model = "gpt-5"\n'))).size).toBe(0)
  })

  it('enables none when config.toml is missing', async () => {
    expect((await readEnabledCodexPlugins(await codexHomeWith(null))).size).toBe(0)
  })

  it('enables none when the Codex home is missing', async () => {
    const home = await codexHomeWith(null)
    expect((await readEnabledCodexPlugins(join(home, 'absent'))).size).toBe(0)
  })

  it('enables none when config.toml is malformed', async () => {
    const home = await codexHomeWith('[plugins."review@market"\nenabled = true')
    expect((await readEnabledCodexPlugins(home)).size).toBe(0)
  })

  it('enables none when config.toml is a directory', async () => {
    const home = await codexHomeWith(null)
    await mkdir(join(home, 'config.toml'))
    expect((await readEnabledCodexPlugins(home)).size).toBe(0)
  })
})
