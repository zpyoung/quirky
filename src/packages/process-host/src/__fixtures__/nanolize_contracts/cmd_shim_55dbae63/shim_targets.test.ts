import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { parseWindowsCmdShim, resolveWindowsCmdShim } from '../../../windows-cmd-shim-resolution'

function withShimDirectory(check: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'shim-targets-'))
  try {
    check(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function writeFixture(file: string, contents = ''): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents, 'utf8')
}

function nodeShim(nodePathLines: string[] = []): string {
  return [
    '@SETLOCAL',
    ...nodePathLines,
    '@IF EXIST "%~dp0node.exe" (',
    '  "%~dp0node.exe" "%~dp0start.js" %*',
    ') ELSE (',
    '  @SET PATHEXT=%PATHEXT:;.JS;=%',
    '  node "%~dp0start.js" %*',
    ')'
  ].join('\n')
}

test('resolves a parent-relative direct target and rereads the shim after an edit', () => {
  const firstBody = '@echo off\n"%~dp0..\\tools\\tool.EXE" %*\n'
  const secondBody = '@echo off\n"%~dp0..\\tools\\replacement.COM" %*\n'
  expect(parseWindowsCmdShim(firstBody)).toEqual({ kind: 'direct', target: '..\\tools\\tool.EXE' })
  expect(parseWindowsCmdShim(secondBody)).toEqual({
    kind: 'direct',
    target: '..\\tools\\replacement.COM'
  })

  if (process.platform !== 'win32') {
    return
  }

  withShimDirectory((root) => {
    const shim = join(root, 'bin', 'tool.cmd')
    const first = join(root, 'tools', 'tool.EXE')
    const second = join(root, 'tools', 'replacement.COM')
    writeFixture(first)
    writeFixture(second)

    writeFixture(shim, firstBody)
    expect(resolveWindowsCmdShim(shim, {})).toEqual({ program: first, prefixArgs: [] })
    expect(resolveWindowsCmdShim(shim, { quirky_disable_cmd_shim_resolution: '1' })).toBeNull()

    writeFixture(shim, secondBody)
    expect(resolveWindowsCmdShim(shim, {})).toEqual({ program: second, prefixArgs: [] })
    rmSync(second)
    expect(resolveWindowsCmdShim(shim, {})).toBeNull()
  })
})

test.skipIf(process.platform !== 'win32')(
  'prefers the sibling Node executable and prepends to the caller’s Node path',
  () => {
    withShimDirectory((root) => {
      const shim = join(root, 'bin', 'tool.cmd')
      const siblingNode = join(root, 'bin', 'node.exe')
      const script = join(root, 'bin', 'start.js')
      const pathDirectory = join(root, 'path')
      const env = { Path: pathDirectory, Node_Path: 'existing', KEEP: 'value' }
      writeFixture(siblingNode)
      writeFixture(script)
      writeFixture(join(pathDirectory, 'node.exe'))
      writeFixture(
        shim,
        nodeShim([
          '@IF NOT DEFINED NODE_PATH (',
          '  @SET "NODE_PATH=deps;shared"',
          ') ELSE (',
          '  @SET "NODE_PATH=deps;shared;%NODE_PATH%"',
          ')'
        ])
      )

      expect(resolveWindowsCmdShim(shim, env)).toEqual({
        program: siblingNode,
        prefixArgs: [script],
        env: { Path: pathDirectory, Node_Path: 'deps;shared;existing', KEEP: 'value' }
      })
      expect(env).toEqual({ Path: pathDirectory, Node_Path: 'existing', KEEP: 'value' })
      expect(resolveWindowsCmdShim(shim, { Path: pathDirectory })).toEqual({
        program: siblingNode,
        prefixArgs: [script],
        env: { Path: pathDirectory, NODE_PATH: 'deps;shared' }
      })
    })
  }
)

test.skipIf(process.platform !== 'win32')(
  'uses PATH directory order and PATHEXT order when choosing Node',
  () => {
    withShimDirectory((root) => {
      const shim = join(root, 'bin', 'tool.cmd')
      const script = join(root, 'bin', 'start.js')
      const first = join(root, 'first')
      const second = join(root, 'second')
      const node = join(second, 'node.exe')
      writeFixture(shim, nodeShim())
      writeFixture(script)
      writeFixture(join(first, 'node.com'))
      writeFixture(join(second, 'node.com'))
      writeFixture(node)

      expect(resolveWindowsCmdShim(shim, { Path: second })).toBeNull()
      expect(
        resolveWindowsCmdShim(shim, { Path: `  "${second}"  `, PathExt: '.EXE;.COM' })
      ).toEqual({ program: node, prefixArgs: [script] })
      expect(
        resolveWindowsCmdShim(shim, { Path: `${first};${second}`, PathExt: '.EXE;.COM' })
      ).toBeNull()
    })
  }
)

test.skipIf(process.platform !== 'win32')(
  'finds the next Node on PATH after the previously selected executable is removed',
  () => {
    withShimDirectory((root) => {
      const shim = join(root, 'bin', 'tool.cmd')
      const script = join(root, 'bin', 'start.js')
      const first = join(root, 'first')
      const second = join(root, 'second')
      const firstNode = join(first, 'node.exe')
      const secondNode = join(second, 'node.exe')
      const env = { PATH: `${first};${second}`, PATHEXT: '.EXE' }
      writeFixture(shim, nodeShim())
      writeFixture(script)
      writeFixture(firstNode)
      writeFixture(secondNode)

      expect(resolveWindowsCmdShim(shim, env)).toEqual({ program: firstNode, prefixArgs: [script] })
      rmSync(firstNode)
      expect(resolveWindowsCmdShim(shim, env)).toEqual({
        program: secondNode,
        prefixArgs: [script]
      })
      rmSync(secondNode)
      expect(resolveWindowsCmdShim(shim, env)).toBeNull()
    })
  }
)
