import { expect, test } from 'vitest'
import { windowsPowerShellPath, windowsSystem32Binary } from '../../windows-system-binary'

test.each([
  {
    source: 'SystemRoot when all three variables are set',
    env: { SystemRoot: 'D:/Windows Install/', SYSTEMROOT: 'E:\\WINNT', windir: 'F:\\Windows' },
    root: 'D:\\Windows Install'
  },
  {
    source: 'SYSTEMROOT before windir',
    env: { SYSTEMROOT: 'E:\\WINNT', windir: 'F:\\Windows' },
    root: 'E:\\WINNT'
  },
  {
    source: 'windir when neither SystemRoot spelling is set',
    env: { windir: 'F:\\Windows' },
    root: 'F:\\Windows'
  },
  {
    source: 'the default Windows directory when no variable is set',
    env: {},
    root: 'C:\\Windows'
  }
])('resolves both binaries using $source', ({ env, root }) => {
  expect(windowsSystem32Binary('taskkill.exe', env)).toBe(`${root}\\System32\\taskkill.exe`)
  expect(windowsPowerShellPath(env)).toBe(
    `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  )
})

test('an empty SystemRoot takes precedence over windir', () => {
  const env = { SystemRoot: '', windir: 'D:\\Windows' }

  expect(windowsSystem32Binary('taskkill.exe', env)).toBe('System32\\taskkill.exe')
  expect(windowsPowerShellPath(env)).toBe('System32\\WindowsPowerShell\\v1.0\\powershell.exe')
})

test('joins an empty or mixed-case binary name to System32 at the drive root', () => {
  const env = { SystemRoot: 'R:/' }

  expect(windowsSystem32Binary('', env)).toBe('R:\\System32')
  expect(windowsSystem32Binary('WhoAmI.EXE', env)).toBe('R:\\System32\\WhoAmI.EXE')
})
