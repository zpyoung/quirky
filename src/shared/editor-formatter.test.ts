import { describe, expect, it } from 'vitest'
import { editorFormatterArgv } from './editor-formatter'

describe('formatter command arguments', () => {
  it('substitutes quoted paths once without interpreting shell syntax in filenames', () => {
    const file = "/repo/a ' $(touch nope) ${relativeFile}.ts"
    expect(
      editorFormatterArgv(
        'formatter --stdin-filepath "${file}" --relative=${relativeFile}',
        file,
        'src/${file}.ts'
      )
    ).toEqual(['formatter', '--stdin-filepath', file, '--relative=src/${file}.ts'])
  })

  it.each(['', 'formatter "unfinished', 'formatter --write ${file}', 'gofmt -w ${file}'])(
    'rejects invalid or file-writing command %s',
    (command) => {
      expect(() => editorFormatterArgv(command, '/repo/a.ts', 'a.ts')).toThrow()
    }
  )
})
