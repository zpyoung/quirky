import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { latestAgentCliRelease } from './agent-cli-latest-release'

it('reads personal Claude channels and Codex package metadata without managed install artifacts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'quirky-personal-cli-channel-'))
  setMainHttpClient({
    proxySession: () => null,
    fetch: async (url) => {
      switch (url) {
        case 'https://downloads.claude.ai/claude-code-releases/stable':
          return new Response('1.2.3\n')
        case 'https://registry.npmjs.org/@anthropic-ai%2fclaude-code/stable':
          return Response.json({ version: '1.2.2' })
        case 'https://api.github.com/repos/openai/codex/releases/latest':
          return Response.json({ tag_name: 'rust-v0.160.0' })
        case 'https://registry.npmjs.org/@openai%2fcodex/latest':
          return Response.json({ version: '0.159.0' })
        default:
          return new Response(null, { status: 404 })
      }
    }
  })
  try {
    const config = join(home, '.claude')
    await mkdir(config)
    await writeFile(join(config, 'settings.json'), JSON.stringify({ autoUpdatesChannel: 'stable' }))
    await expect(
      latestAgentCliRelease({ kind: 'claude' }, '/bin/claude', { HOME: home })
    ).resolves.toBe('1.2.3')
    await expect(
      latestAgentCliRelease({ kind: 'claude' }, '/node_modules/claude', { HOME: home })
    ).resolves.toBe('1.2.2')
    await expect(latestAgentCliRelease({ kind: 'codex' }, '/bin/codex', {})).resolves.toBe(
      '0.160.0'
    )
    await expect(latestAgentCliRelease({ kind: 'codex' }, '/node_modules/codex', {})).resolves.toBe(
      '0.159.0'
    )
  } finally {
    setMainHttpClient(null)
    await rm(home, { recursive: true, force: true })
  }
})
