/** A small workspace where every kind of change has a different reach. */
export const SAMPLE_WORKSPACE = {
  'README.md': '# Sample\n',
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@app/*": ["./src/*"] } } }',
  'src/alias/index.ts': "export const load = () => 'other'\nexport const format = () => 'other'\n",
  'src/format.ts': 'export const format = (value: string) => value.trim()\n',
  'src/index.ts': "export { load } from './store'\nexport * from './format'\n",
  'src/main.ts': `import { format, load } from '@app/index'
import { extra } from './extra'

export async function start() {
  extra(format(await load('private-literal')))
}
`,
  'src/start.test.ts': `import { expect, it } from 'vitest'
import { start } from './main'

it('starts', async () => {
  expect(await start()).toBe(undefined)
})
`,
  'src/store.ts': `import { readFile } from 'node:fs/promises'

export function load(id: string) {
  return parse(id)
}

// A comment nobody should find in the cache: private-literal.
function parse(id: string) {
  return readFile(id, 'utf8')
}
`
}
