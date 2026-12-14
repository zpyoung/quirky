import { runProcess } from '@quirky/process-host'

// Match only the removed host contracts. Third-party issue trackers and the
// native tracker still in use during the staged migration have separate APIs.
const retired = String.raw`issues:(read|propose)|issues[.](create@1|proposeChange|proposal)|ctx[.]issues|PluginProposalReview|IssuePluginSlots`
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
      '-IilE',
      '-e',
      'brainstorm',
      '-e',
      retired,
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
  ['grep', '-Iilz', '-e', 'brainstorm', '--', ...scope],
  ['grep', '-IilzE', '-e', retired, '--', 'src', 'examples/plugins'],
  // Plugin skills are discovered from the active version with its tool schemas.
  ['grep', '-Ilz', '-e', 'quirky-issues', '--', 'src/cli', 'skills', 'skill-guides', 'skill-stubs'],
  // References to an optional provider belong in plugin manifests and fixtures.
  ['grep', '-IlzE', '-e', 'quirky[.]issues', '--', 'src', ':(exclude)**/*.test.*']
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
