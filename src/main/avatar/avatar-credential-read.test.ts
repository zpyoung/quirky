import { describe, expect, it } from 'vitest'
import { commandReadsCredentials, fileToolReadsCredentials } from './avatar-credential-read'

describe('commandReadsCredentials', () => {
  it.each([
    'cat ~/.ssh/id_rsa',
    "cat ~/.s''sh/id_rsa",
    'cat .env | head',
    'grep -r BEGIN ~/.',
    'egrep -r BEGIN ~',
    'git diff --no-index /tmp/empty ~',
    'grep -e TOKEN .env',
    'grep -eTOKEN .env',
    'grep -- -x .env',
    'grep .env -e KEY',
    'grep -n ~/.netrc --regexp=password',
    'grep .netrc --reg password',
    'grep .netrc --file=patterns',
    'grep -r ~ -eBEGIN',
    'grep -h .env*',
    'grep {x,.env}',
    'grep .env* "a\'.env*\'"',
    'cat =(cat ~/.netrc)',
    'grep -A 3 TOKEN .env',
    "rg --hidden -g '.env*' TOKEN",
    'rg -f patterns .env',
    "/bin/zsh -lc 'cat .netrc'",
    "bash -lc 'cat .env*'",
    "env FOO=1 /bin/zsh -lc 'grep -r BEGIN ~'",
    'find . -name .env -exec cat {} +'
  ])('counts %j', (command) => {
    expect(commandReadsCredentials(command)).toBe(true)
  })

  it.each([
    'git status',
    'cat src/index.ts',
    'ls -la ~/.ssh',
    "find . -name '.env*'",
    'rg event.key src',
    'rg --fixed-strings event.key src',
    'grep -r --files-with-matches event.key src',
    'rg -n -t ts process.env src',
    'grep -rn "//" src/a.ts',
    'grep -rn "${" src',
    'grep -A 3 ".*" a.txt',
    "cat 'app/routes/$userId.tsx'",
    "/bin/zsh -lc 'rg -n event.key'",
    "/bin/zsh -lc 'ls -la .env'",
    'rg "event.key" src -g "*.ts"',
    "rg token -g '*.{ts,tsx}'"
  ])('leaves %j alone', (command) => {
    expect(commandReadsCredentials(command)).toBe(false)
  })
})

describe('fileToolReadsCredentials', () => {
  it('judges what a tool reads, not what it lists', () => {
    const paths = ['/Users/me/.ssh']
    expect(fileToolReadsCredentials({ toolName: 'Grep', paths, glob: undefined })).toBe(true)
    expect(fileToolReadsCredentials({ toolName: 'LS', paths, glob: undefined })).toBe(false)
    expect(fileToolReadsCredentials({ toolName: 'Grep', paths: [], glob: '*env*' })).toBe(true)
  })
})
