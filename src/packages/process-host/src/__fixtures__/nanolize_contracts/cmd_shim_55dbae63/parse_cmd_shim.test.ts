import { describe, expect, test } from 'vitest'
import { parseWindowsCmdShim } from '../../../windows-cmd-shim-resolution'

const npmHeader = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0'
]

function npmNodeShim(script: string): string {
  return [
    ...npmHeader,
    '',
    String.raw`IF EXIST "%dp0%\node.exe" (`,
    String.raw`  SET "_prog=%dp0%\node.exe"`,
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`
  ].join('\r\n')
}

function pnpmNodeShim(
  script: string,
  fallbackScript = script,
  nodePath?: { prefix: string; fallback: string }
): string {
  return [
    '@SETLOCAL',
    ...(nodePath
      ? [
          '@IF NOT DEFINED NODE_PATH (',
          `  @SET "NODE_PATH=${nodePath.prefix}"`,
          ') ELSE (',
          `  @SET "NODE_PATH=${nodePath.fallback}"`,
          ')'
        ]
      : []),
    String.raw`@IF EXIST "%~dp0\node.exe" (`,
    `  "%~dp0\\node.exe"  "%~dp0\\${script}" %*`,
    ') ELSE (',
    '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
    `  node  "%~dp0\\${fallbackScript}" %*`,
    ')'
  ].join('\n')
}

function npmDirectShim(target: string): string {
  return `@echo off\n"%~dp0${target}" %*`
}

describe('parseWindowsCmdShim', () => {
  test('reads a BOM-prefixed npm Node shim with CRLF and preserves the written script path', () => {
    const script = String.raw`..\My Tool\Run.JS`
    expect(parseWindowsCmdShim(`\uFEFF${npmNodeShim(script)}\r\n`)).toEqual({
      kind: 'node',
      script: String.raw`..\My Tool\Run.JS`
    })
  })

  test('reads a pnpm Node shim with the same relative script in both branches', () => {
    expect(parseWindowsCmdShim(pnpmNodeShim('lib/start.mjs'))).toEqual({
      kind: 'node',
      script: 'lib/start.mjs'
    })
  })

  test('returns the full NODE_PATH prepend as one string', () => {
    const prefix = String.raw`C:\my store\deps;D:\shared`
    const body = pnpmNodeShim('start.js', 'start.js', { prefix, fallback: `${prefix};%NODE_PATH%` })
    expect(parseWindowsCmdShim(body)).toEqual({
      kind: 'node',
      script: 'start.js',
      nodePathPrefix: String.raw`C:\my store\deps;D:\shared`
    })
  })

  test('preserves an explicitly empty NODE_PATH prepend', () => {
    const body = pnpmNodeShim('start.js', 'start.js', { prefix: '', fallback: ';%NODE_PATH%' })
    expect(parseWindowsCmdShim(body)).toEqual({
      kind: 'node',
      script: 'start.js',
      nodePathPrefix: ''
    })
  })

  test('rejects a Node shim whose two branches select different scripts', () => {
    expect(parseWindowsCmdShim(pnpmNodeShim('start.js', 'other.js'))).toBeNull()
  })

  test.each([
    { prefix: 'deps', fallback: '%NODE_PATH%;deps' },
    { prefix: 'deps', fallback: 'other;%NODE_PATH%' },
    { prefix: '%APPDATA%', fallback: '%APPDATA%;%NODE_PATH%' }
  ])('rejects a NODE_PATH block with prefix $prefix and fallback $fallback', (nodePath) => {
    expect(parseWindowsCmdShim(pnpmNodeShim('start.js', 'start.js', nodePath))).toBeNull()
  })

  test('reads an npm direct shim with a one-character target', () => {
    expect(parseWindowsCmdShim(npmDirectShim('a'))).toEqual({ kind: 'direct', target: 'a' })
  })

  test('reads an npm direct shim that finds its own directory in a subroutine', () => {
    const body = [...npmHeader, String.raw`"%dp0%\bin\tool.exe"   %*`].join('\n')
    expect(parseWindowsCmdShim(body)).toEqual({ kind: 'direct', target: String.raw`bin\tool.exe` })
  })

  test('reads a pnpm direct shim with a parent-relative target', () => {
    const body = ['@SETLOCAL', String.raw`@"%~dp0\..\tools\Tool.COM" %*`].join('\n')
    expect(parseWindowsCmdShim(body)).toEqual({
      kind: 'direct',
      target: String.raw`..\tools\Tool.COM`
    })
  })

  test.each([
    ['empty input', ''],
    ['only blank lines', '\uFEFF \r\n\t\r\n'],
    ['a bare PATH command', '@echo off\ntool %*'],
    ['a missing argument forwarder', '@echo off\n"%~dp0tool.exe"'],
    ['a command before the shim', `echo extra\n${npmDirectShim('tool.exe')}`],
    ['a command after the shim', `${npmDirectShim('tool.exe')}\necho extra`]
  ])('rejects %s', (_, body) => {
    expect(parseWindowsCmdShim(body)).toBeNull()
  })

  test.each(['', '/tool.exe', 'D:tool.exe', 'tool.exe:stream', '%TOOL%.exe', 'one&two.exe'])(
    'rejects the direct target %j',
    (target) => {
      expect(parseWindowsCmdShim(npmDirectShim(target))).toBeNull()
    }
  )

  test('rejects a Node script with an unexpanded variable', () => {
    expect(parseWindowsCmdShim(npmNodeShim('%TOOL%.js'))).toBeNull()
    expect(parseWindowsCmdShim(pnpmNodeShim('%TOOL%.js'))).toBeNull()
  })
})
