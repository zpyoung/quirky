import { describe, expect, it } from 'vitest'
import { classifyLinkedFile } from './launchable-file-type'

const text = new TextEncoder().encode('echo hi\n')
const shebang = new TextEncoder().encode('#!/bin/sh\necho hi\n')
const macho = Uint8Array.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0])
const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0])

function file(names: string[], mode: number, head: Uint8Array) {
  return { names, isFile: true, isDirectory: false, mode, head }
}

describe('classifyLinkedFile', () => {
  it('shows launchable script text in the editor instead of running it', () => {
    expect(classifyLinkedFile(file(['/r/run.sh'], 0o644, text))).toBe('view-as-text')
    expect(classifyLinkedFile(file(['/r/run'], 0o755, shebang))).toBe('view-as-text')
  })

  it('reveals binaries, bundles and archives', () => {
    expect(classifyLinkedFile(file(['/r/tool'], 0o755, macho))).toBe('reveal')
    expect(classifyLinkedFile(file(['/r/run.sh'], 0o644, macho))).toBe('reveal')
    expect(classifyLinkedFile(file(['/r/a.zip'], 0o644, zip))).toBe('reveal')
    expect(
      classifyLinkedFile({
        names: ['/r/Thing.app'],
        isFile: false,
        isDirectory: true,
        mode: 0o755,
        head: new Uint8Array()
      })
    ).toBe('reveal')
  })

  it('judges a symlink by every name in its chain', () => {
    expect(classifyLinkedFile(file(['/r/readme.txt', '/r/run.command'], 0o644, text))).toBe(
      'view-as-text'
    )
  })

  it('opens ordinary documents, even ones marked executable on shared mounts', () => {
    expect(classifyLinkedFile(file(['/r/notes.pdf'], 0o644, text))).toBe('open')
    expect(classifyLinkedFile(file(['/r/notes.pdf'], 0o755, text))).toBe('open')
  })
})
