import { afterEach, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_RUNTIME } from './antigravity-acp-runtime'

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  ['darwin', 'arm64', '/macos/agy-acp-server-1.3.0-darwin-arm64.zip'],
  ['linux', 'arm64', '/linux/agy-acp-server-1.3.0-linux-arm64.zip'],
  ['linux', 'x64', '/linux/agy-acp-server-1.3.0-linux-x86_64.zip']
] as const)('selects the pinned Antigravity download for %s %s', (platform, arch, path) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  vi.spyOn(process, 'arch', 'get').mockReturnValue(arch)

  const pin = ANTIGRAVITY_ACP_RUNTIME.pin()
  expect(pin?.url).toContain(path)
})

it('does not offer an Antigravity download on Intel Macs', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.spyOn(process, 'arch', 'get').mockReturnValue('x64')

  expect(ANTIGRAVITY_ACP_RUNTIME.pin()).toBeNull()
})
