import { expect, it } from 'vitest'
import { permittedRun } from './command-words'

const TEMPLATE = 'pnpm lint:files -- {files}'
const read = (command: string, cwd?: string) => permittedRun(command, TEMPLATE, '/work/app', cwd)

it.each([
  ['pnpm lint:files -- src/b.ts ./src/a.ts', ['src/a.ts', 'src/b.ts'], false],
  ['cd /work/app && pnpm lint:files -- /work/app/src/a.ts 2>&1', ['src/a.ts'], true],
  [`/bin/zsh -lc 'cd /work/app && pnpm lint:files -- "src/a b.ts"'`, ['src/a b.ts'], true]
])('reads %s as a run of the permitted command', (command, files, placed) => {
  expect(read(command)).toEqual({ files, placed })
})

it.each([
  'pnpm lint:files -- src/a.ts || true',
  'pnpm lint:files -- src/a.ts; true',
  'pnpm lint:files -- src/a.ts | tail -5',
  'pnpm lint:files -- src/a.ts > /dev/null',
  'pnpm lint:files -- $(echo src/a.ts)',
  'pnpm lint:files -- src/*.ts',
  'pnpm lint:files -- src/a.ts &',
  'pnpm lint:files -- src/a.ts\nrm -rf src',
  'pnpm lint:files -- --help',
  'pnpm lint:files -- ../other/a.ts',
  'pnpm lint:files --',
  'pnpm lint:files src/a.ts',
  'SKIP=1 pnpm lint:files -- src/a.ts',
  'echo pnpm lint:files -- src/a.ts',
  'cd /work/other && pnpm lint:files -- src/a.ts',
  `sh -c 'pnpm lint:files -- src/a.ts; true'`
])('does not take %s for it', (command) => {
  expect(read(command)).toBeNull()
})

it('needs the call’s own folder to be the workspace', () => {
  expect(read('pnpm lint:files -- src/a.ts', '/work/app/')).toEqual({
    files: ['src/a.ts'],
    placed: true
  })
  expect(read('pnpm lint:files -- src/a.ts', '/work/app/nested')).toBeNull()
})
