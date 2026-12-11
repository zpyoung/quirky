import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseWindowsCmdShim, resolveWindowsCmdShim } from '../../../windows-cmd-shim-resolution'

test('declines a missing shim and a shim whose executable is missing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cmd-shim-'))
  try {
    const shim = join(directory, 'tool.cmd')

    expect(resolveWindowsCmdShim(shim, {})).toBeNull()

    writeFileSync(shim, '@echo off\n"%~dp0tool.exe" %*\n', 'utf8')
    expect(resolveWindowsCmdShim(shim, {})).toBeNull()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('declines a hand-written wrapper even when its named executable exists', () => {
  const validShim = '@echo off\n"%~dp0tool.exe" %*\n'
  const wrapper = '@echo off\n"%~dp0tool.exe" --extra %*\n'
  expect(parseWindowsCmdShim(validShim)).toEqual({ kind: 'direct', target: 'tool.exe' })
  expect(parseWindowsCmdShim(wrapper)).toBeNull()

  if (process.platform !== 'win32') {
    return
  }

  const directory = mkdtempSync(join(tmpdir(), 'cmd-shim-'))
  try {
    const shim = join(directory, 'tool.cmd')
    const target = join(directory, 'tool.exe')
    writeFileSync(target, '')
    writeFileSync(shim, validShim, 'utf8')
    expect(resolveWindowsCmdShim(shim, {})).toEqual({ program: target, prefixArgs: [] })

    writeFileSync(shim, wrapper, 'utf8')
    expect(resolveWindowsCmdShim(shim, {})).toBeNull()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
