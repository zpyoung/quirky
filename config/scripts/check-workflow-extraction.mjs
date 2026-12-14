import { readFile } from 'node:fs/promises'
import { runProcess } from '@quirky/process-host'
const result = await runProcess({
  program: 'git',
  args: ['ls-files', '-z', 'src', 'mobile/src', 'resources', 'tests', 'examples'],
  cwd: process.cwd(),
  maxOutputBytes: 16777216,
  timeoutMs: 30000
})
if (result.code !== 0) {
  throw new Error('Unable to enumerate tracked sources')
}
for (const path of result.stdout.split('\0').filter(Boolean)) {
  if (
    /brainstorm/i.test(path) ||
    (/\.(?:[cm]?[jt]sx?|css|json|md|html|ya?ml)$/.test(path) &&
      /brainstorm/i.test(await readFile(path, 'utf8')))
  ) {
    throw new Error(`Native feature dependency in ${path}`)
  }
}
