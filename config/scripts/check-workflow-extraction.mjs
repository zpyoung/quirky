import { runProcess } from '@quirky/process-host'

const scope = [
  '.',
  ':(exclude)plugins/brainstorm/**',
  ':(exclude)docs/**',
  ':(exclude)CHANGELOG.md',
  ':(exclude)config/plugin-projects.json',
  ':(exclude)config/scripts/check-workflow-extraction.mjs'
]
if (process.argv.includes('--built')) {
  const guard = await runProcess({
    program: 'git',
    args: [
      'grep',
      '--no-index',
      '-Iil',
      '-e',
      'brainstorm',
      '--',
      'out/cli',
      'out/main',
      'out/plugins',
      'out/renderer',
      'out/web',
      'out/mobile-web'
    ],
    cwd: process.cwd(),
    timeoutMs: 60000
  })
  if (guard.code !== 1) {
    throw new Error(guard.stdout || guard.stderr || 'Unable to inspect build')
  }
}
for (const args of [
  ['ls-files', '-z', '--', ...scope],
  ['grep', '-Iilz', '-e', 'brainstorm', '--', ...scope]
]) {
  const result = await runProcess({
    program: 'git',
    args,
    cwd: process.cwd(),
    maxOutputBytes: 16777216,
    timeoutMs: 60000
  })
  if (result.code !== 0 && !(args[0] === 'grep' && result.code === 1)) {
    throw new Error(result.stderr || 'Could not inspect tracked sources')
  }
  const names = result.stdout.split('\0').filter(Boolean)
  const leaks = args[0] === 'grep' ? names : names.filter((path) => /brainstorm/i.test(path))
  if (leaks.length) {
    throw new Error(`Native feature dependency in ${leaks.join(', ')}`)
  }
}
