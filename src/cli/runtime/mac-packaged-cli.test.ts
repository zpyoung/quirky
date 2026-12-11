import { afterEach, describe, expect, it, vi } from 'vitest'
import { PACKAGED_MAC_APP_EXECUTABLE_ENV, reenterMacElectronServe } from './mac-packaged-cli'

const didReenter = new Error('replaced by Electron')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe.skipIf(process.platform !== 'darwin')('packaged Mac serve re-entry', () => {
  it('keeps argv and transfers PID ownership, without looping under Electron', () => {
    const execve = vi.spyOn(process, 'execve').mockImplementation(() => {
      throw didReenter
    })
    const argv = ['--json', 'serve', '--bind=127.0.0.1']
    vi.stubEnv(PACKAGED_MAC_APP_EXECUTABLE_ENV, process.execPath)
    vi.stubEnv('ELECTRON_RUN_AS_NODE', undefined)
    expect(() => reenterMacElectronServe(argv)).toThrow(didReenter)
    expect(execve.mock.calls[0]?.slice(0, 2)).toEqual([
      process.execPath,
      [process.execPath, process.argv[1], ...argv]
    ])
    expect(execve.mock.calls[0]?.[2]).toMatchObject({ ELECTRON_RUN_AS_NODE: '1' })
    expect(execve.mock.calls[0]?.[2]).not.toHaveProperty(PACKAGED_MAC_APP_EXECUTABLE_ENV)

    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    reenterMacElectronServe(argv)
    expect(execve).toHaveBeenCalledOnce()
  })
})
