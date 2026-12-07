import { describe, expect, it } from 'vitest'
import {
  brainstormToolDecision,
  isStandaloneQuirkyConsult,
  peerToolDecision,
  type BrainstormToolInput,
  type BrainstormToolVerdict
} from './brainstorm-read-only-policy'

const scratchDir = '/Users/o/Library/chat-scratch/abc'
const sessionFolder = '/work/repo/.quirky/brainstorms/inbox'

function decide(input: Partial<BrainstormToolInput> & Pick<BrainstormToolInput, 'tool'>) {
  return brainstormToolDecision({ scratchDir, sessionFolder, ...input })
}

describe('brainstormToolDecision', () => {
  describe('edit and write', () => {
    it.each([
      ['edit', `${scratchDir}/step.json`, 'allow'],
      ['write', `${scratchDir}/nested/mock.html`, 'allow'],
      ['write', scratchDir, 'allow'],
      ['edit', '/work/repo/src/app.ts', 'deny'],
      ['write', `${sessionFolder}/session.json`, 'deny'],
      ['edit', `${scratchDir}-other/step.json`, 'deny'],
      ['write', `${scratchDir}/../elsewhere/x.json`, 'deny'],
      ['edit', 'step.json', 'deny'],
      ['write', undefined, 'deny']
    ] as const)('%s of %s is %s', (tool, path, verdict) => {
      expect(decide({ tool, ...(path === undefined ? {} : { path }) })).toBe(verdict)
    })

    describe('with the real path', () => {
      const path = `${scratchDir}/link/package.json`

      it('denies a path inside scratch that resolves outside it', () => {
        expect(decide({ tool: 'edit', path, realPath: '/work/repo/src/package.json' })).toBe('deny')
      })

      it('allows a path whose real path stays inside scratch', () => {
        expect(decide({ tool: 'write', path, realPath: `${scratchDir}/real/package.json` })).toBe(
          'allow'
        )
      })

      it('compares the real path with the real scratch dir when scratch is itself a link', () => {
        const realScratchDir = '/private/var/chat-scratch/abc'
        expect(
          decide({ tool: 'write', path, realPath: `${realScratchDir}/x.json`, realScratchDir })
        ).toBe('allow')
        expect(
          decide({ tool: 'write', path, realPath: `${scratchDir}/x.json`, realScratchDir })
        ).toBe('deny')
      })

      it('denies a lexical path outside scratch even when the real path is inside', () => {
        expect(
          decide({ tool: 'edit', path: '/work/repo/a.ts', realPath: `${scratchDir}/a.ts` })
        ).toBe('deny')
      })
    })
  })

  describe('bash', () => {
    const ALLOWED = [
      'cat src/a.ts',
      'ls -la',
      'find . -name "*.ts"',
      'grep -rn foo src',
      'rg foo',
      'head -n 5 README.md',
      'tail -f log',
      'wc -l a.ts',
      'sed -n 1,20p a.ts',
      "sed -n '1,20p' a.ts",
      "sed -n '/foo/p' a.ts",
      "sed -n '$p' a.ts",
      "sed -n '/start/,/end/p' a.ts",
      "sed -n '/a\\.b/p' a.ts",
      'git log --oneline',
      'git show HEAD',
      'git diff main',
      'git status',
      'git blame a.ts',
      'git ls-files',
      'git rev-parse HEAD',
      'pwd',
      'which node',
      'date',
      'echo hello',
      'quirky brainstorm step --file x.json',
      'quirky skills list',
      'quirky view open',
      'cat a.ts | grep foo | wc -l',
      'git status && git diff',
      'grep "a>b" src',
      "grep 'a<b' src",
      'echo "a; rm x"',
      "echo 'a && b'",
      'find . -name "*.ts" -o -name "*.tsx"'
    ]
    const ASKED = [
      'npm test',
      'rm -rf build',
      'git commit -m x',
      'git push',
      'quirky ask "ok?"',
      'sed -i s/a/b/ a.ts',
      'sed s/a/b/ a.ts',
      "sed -n 'w out.txt' a.ts",
      "sed -n 's#a#b#w f' a.ts",
      "sed -n '\\#x#w f' a.ts",
      "sed -n 's|a|b|e' a.ts",
      "sed -n 'y/abc/xyz/' a.ts",
      "sed -n '1p;w f' a.ts",
      "sed -n '/foo/w f' a.ts",
      "sed -n '1,3p\nw f' a.ts",
      "sed -n '/a/Ip' a.ts",
      "sed -n 'p' a.ts",
      'sed -n',
      "sed -n -e '1p' a.ts",
      'find . -delete',
      'find . -name x -exec rm {} ;',
      'echo hi > out.txt',
      'echo hi >> out.txt',
      'cat a.ts 2>&1',
      'cat a.ts | tee out.txt',
      'ls; rm -rf x',
      'ls && rm x',
      'cat $(ls)',
      'cat `ls`',
      'ls &',
      'rg --pre ./hook foo',
      'git diff --output=patch.diff',
      'cat < README.md',
      'wc -l < README.md',
      'cat <<< hi',
      'cat<README.md',
      'find . "-delete"',
      "find . '-delete'",
      'find . -de""lete',
      'find . -\\delete',
      'rg "--pre=./hook" foo',
      "rg '--pre' ./hook foo",
      'rg --p""re ./hook foo',
      'git diff "--output=patch.diff"',
      'cat "unterminated',
      "cat 'unterminated",
      'echo "$(rm x)"',
      'echo "`rm x`"',
      'ls "a" ; rm "b"',
      'ls (rm x)',
      'cat a.ts \\',
      'FOO=1 ls',
      '/bin/cat a.ts',
      ''
    ]

    it.each(ALLOWED)('allows %s', (command) => {
      expect(decide({ tool: 'bash', command })).toBe('allow')
    })

    it.each(ASKED)('asks about %j', (command) => {
      expect(decide({ tool: 'bash', command })).toBe('ask')
    })

    it('asks when there is no command', () => {
      expect(decide({ tool: 'bash' })).toBe('ask')
    })
  })

  it('asks about any other tool', () => {
    const verdict: BrainstormToolVerdict = decide({ tool: 'other' })
    expect(verdict).toBe('ask')
  })
})

describe('peerToolDecision', () => {
  it.each(['read', 'search'] as const)('allows %s', (tool) => {
    expect(peerToolDecision({ tool })).toBe('allow')
  })

  it.each(['edit', 'write', 'other'] as const)('denies %s', (tool) => {
    expect(peerToolDecision({ tool })).toBe('deny')
  })

  it.each(['cat src/a.ts', 'git diff main', 'cat a.ts | grep foo | wc -l', "sed -n '1,20p' a.ts"])(
    'allows read-only bash %j',
    (command) => {
      expect(peerToolDecision({ tool: 'bash', command })).toBe('allow')
    }
  )

  // a brainstorm asks the owner about these; a peer has no owner watching, so they are denied
  it.each(['npm test', 'rm -rf build', 'echo hi > out.txt', 'cat $(ls)', ''])(
    'denies unlisted bash %j',
    (command) => {
      expect(peerToolDecision({ tool: 'bash', command })).toBe('deny')
    }
  )

  it.each([
    'quirky view open',
    'quirky brainstorm step --file x.json',
    'quirky skills list',
    'ls && quirky view open',
    '/usr/local/bin/quirky skills list',
    'quirky consult fable "is it safe?"'
  ])('denies any quirky command %j', (command) => {
    expect(peerToolDecision({ tool: 'bash', command })).toBe('deny')
  })

  it('denies bash with no command', () => {
    expect(peerToolDecision({ tool: 'bash' })).toBe('deny')
  })
})

describe('isStandaloneQuirkyConsult', () => {
  it.each([
    'quirky consult neon fable "Is the flag safe? See src/main/pty/reattach.ts"',
    "quirky consult neon 'costs $5 (maybe) > budget; ok | fine & done'",
    'quirky consult wait --id c-1',
    'quirky consult open-point neon "neon says the lock holds"'
  ])('accepts %j', (command) => {
    expect(isStandaloneQuirkyConsult(command)).toBe(true)
  })

  it.each([
    ['chaining', 'quirky consult neon "a"; rm -rf x'],
    ['and-chaining', 'quirky consult neon "a" && rm x'],
    ['a pipe', 'quirky consult neon "a" | tee out'],
    ['backgrounding', 'quirky consult neon "a" &'],
    ['a newline', 'quirky consult neon "a"\nrm x'],
    ['redirection', 'quirky consult neon "a" > out.txt'],
    ['input redirection', 'quirky consult neon < brief.txt'],
    ['a bare variable', 'quirky consult neon $BRIEF'],
    ['a variable in double quotes', 'quirky consult neon "$BRIEF"'],
    ['command substitution', 'quirky consult neon "$(cat brief)"'],
    ['backticks', 'quirky consult neon `cat brief`'],
    ['a subshell', '(quirky consult neon "a")'],
    ['an unclosed quote', 'quirky consult neon "a'],
    ['another quirky command', 'quirky view open'],
    ['a path to quirky', '/usr/local/bin/quirky consult neon "a"'],
    ['an env prefix', 'FOO=1 quirky consult neon "a"'],
    ['nothing', '']
  ])('rejects %s', (_label, command) => {
    expect(isStandaloneQuirkyConsult(command)).toBe(false)
  })
})
