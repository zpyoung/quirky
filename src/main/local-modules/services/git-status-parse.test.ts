import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { LOCAL_MODULE_GIT_STATUS_PARSE_WORKER_ID } from '../../../shared/local-modules/services'
import { createWorkerRouter } from '../worker-router'
import { run } from './git-status-parse.worker'
import {
  gitStatusParseService,
  parseGitStatusInstalled,
  type GitStatusParseInput
} from './git-status-parse-service'

const oid = 'a'.repeat(40)
const SAMPLES: Record<string, string> = {
  'branch with upstream and mixed rows':
    '# branch.oid abc123\n# branch.head feature/x\n# branch.upstream origin/feature/x\n# branch.ab +2 -1\n' +
    '1 M. N... 100644 100644 100644 aaaa aaaa src/staged.ts\n' +
    '1 .M N... 100644 100644 100644 bbbb bbbb src/unstaged.ts\n' +
    '1 MM N... 100644 100644 100644 cccc cccc src/both.ts\n' +
    '? new.txt\n! dist/\n',
  'detached head':
    '# branch.oid abc123\n# branch.head (detached)\n1 A. N... 000000 100644 100644 0000 aaaa added.ts\n',
  'rename with spaces and old path':
    '2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.ts\told name.ts\n',
  'copy in worktree': '2 .C N... 100644 100644 100644 aaaa bbbb C75 copy.ts\torig.ts\n',
  'quoted and octal-escaped paths':
    '? "dir/with\\ttab.txt"\n? "caf\\303\\251.txt"\n1 .M N... 100644 100644 100644 aaaa aaaa "q\\"uote.ts"\n',
  'submodule rows': `1 M. S... 160000 160000 160000 ${oid} ${oid} sub/a\n1 .M SCM. 160000 160000 160000 ${oid} ${oid} sub/b\n1 .M S..U 160000 160000 160000 ${oid} ${oid} sub/c\n`,
  'unmerged rows keep their order':
    '1 M. N... 100644 100644 100644 aaaa aaaa first.ts\nu UU N... 100644 100644 100644 100644 a b c conflict.ts\n? last.txt\n',
  'crlf endings and no trailing newline':
    '? one.txt\r\n1 .D N... 100644 100644 000000 aaaa aaaa gone.ts',
  'empty output': ''
}

function input(text: string, limit = 0): GitStatusParseInput {
  return { text, limit }
}

it.each(Object.entries(SAMPLES))('worker output equals the installed parse: %s', (_name, text) => {
  expect(run(input(text))).toEqual(parseGitStatusInstalled(input(text)))
})

it('worker stops at the entry cap exactly like the installed parser', () => {
  const text = '? a\n? b\n? c\n? d\n'
  expect(run(input(text, 2))).toEqual(parseGitStatusInstalled(input(text, 2)))
  expect(run(input(text, 2)).stoppedEarly).toBe(true)
})

it('worker output satisfies the service output schema', () => {
  for (const text of Object.values(SAMPLES)) {
    expect(gitStatusParseService.output.safeParse(run(input(text))).success).toBe(true)
  }
})

let directory: string | undefined
let entryPath: string
let workerBody: string

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-git-status-service-test-'))
  entryPath = join(directory, 'worker-entry.cjs')
  await build({
    entryPoints: [resolve('src/main/local-modules/worker-entry.ts')],
    outfile: entryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  const result = await build({
    entryPoints: [resolve('src/main/local-modules/services/git-status-parse.worker.ts')],
    bundle: false,
    write: false,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  workerBody = result.outputFiles[0].text
})

afterAll(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
  }
})

it('serves the standalone worker through the router and matches the installed parse', async () => {
  const subject = createWorkerRouter({ entryPath })
  try {
    const hash = createHash('sha256').update(workerBody).digest('hex')
    const staged = await subject.stageWorkers([
      {
        id: LOCAL_MODULE_GIT_STATUS_PARSE_WORKER_ID,
        kind: 'worker',
        imports: [],
        exports: ['run'],
        digest: hash,
        hash,
        body: workerBody
      }
    ])
    staged.commit()
    const text = SAMPLES['rename with spaces and old path'] + SAMPLES['submodule rows']
    await expect(subject.route(gitStatusParseService, input(text))).resolves.toEqual(
      parseGitStatusInstalled(input(text))
    )
  } finally {
    subject.resetWorkers()
  }
})
