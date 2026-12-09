import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readKeybindingFile } from './keybinding-file'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quirky-keybindings-bom-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

it('reads a keybindings file saved with a UTF-8 BOM', () => {
  const path = join(dir, 'keybindings.json')
  const document = { version: 1, keybindings: { 'tab.newTerminal': ['Mod+Alt+A'] } }
  writeFileSync(path, `﻿${JSON.stringify(document)}`)

  const snapshot = readKeybindingFile(path, 'darwin')

  expect(snapshot.diagnostics).toEqual([])
  expect(snapshot.overrides['tab.newTerminal']).toEqual(['Mod+Alt+A'])
})
