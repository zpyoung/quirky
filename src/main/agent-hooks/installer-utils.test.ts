import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  chmodSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  createManagedCommandMatcher,
  getSharedManagedScriptPath,
  hookDefinitionHasManagedCommand,
  removeManagedCommands,
  wrapPosixHookCommand,
  readHooksJsonWithRaw,
  writeManagedScript,
  writeHooksJson,
  type HooksConfig
} from './installer-utils'
import { buildPosixAgentHookPostCommand } from './hook-post-command'
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from './hook-stdin-contract'
import { wrapRuntimeHomeHookCommand } from './runtime-home-hook-command'
import { findBareHookCommandVariables } from './managed-hook-command-env.test-fixture'

const PANE_GUARD = '[ -n "${QUIRKY_PANE_KEY-}${QUIRKY_AGENT_PANE-}" ]'
// managed hooks run only inside a Quirky pane, which CI's shell is not
const IN_PANE_ENV = { ...process.env, QUIRKY_PANE_KEY: 'tab-1:leaf-1' }

let tmpDir: string
let configPath: string

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'quirky-installer-utils-test-'))
  configPath = join(tmpDir, 'settings.json')
})

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('readHooksJsonWithRaw', () => {
  it('returns the parsed config together with the exact bytes it came from', () => {
    const contents = '{"hooks": {"Stop": []}, "custom": 1}\n'
    writeFileSync(configPath, contents, 'utf-8')

    expect(readHooksJsonWithRaw(configPath)).toEqual({
      raw: contents,
      config: { hooks: { Stop: [] }, custom: 1 }
    })
  })

  it('parses one leading BOM while preserving the exact raw contents', () => {
    const contents = '\uFEFF{"hooks": {"Stop": []}, "custom": 1}\n'
    writeFileSync(configPath, contents, 'utf-8')

    expect(readHooksJsonWithRaw(configPath)).toEqual({
      raw: contents,
      config: { hooks: { Stop: [] }, custom: 1 }
    })
  })

  it('rejects multiple or misplaced BOM characters', () => {
    const body = '{"hooks": {"Stop": []}}'
    for (const contents of [`\uFEFF\uFEFF${body}`, ` \uFEFF${body}`, `{\uFEFF"hooks": {}}`]) {
      writeFileSync(configPath, contents, 'utf-8')

      expect(readHooksJsonWithRaw(configPath)).toEqual({
        raw: contents,
        config: null
      })
    }
  })

  it('reports a missing file as an empty config with no raw bytes', () => {
    expect(readHooksJsonWithRaw(configPath)).toEqual({ raw: null, config: {} })
  })

  it('keeps the raw bytes when the contents are not a JSON object', () => {
    writeFileSync(configPath, 'not json\n', 'utf-8')

    expect(readHooksJsonWithRaw(configPath)).toEqual({
      raw: 'not json\n',
      config: null
    })
  })
})

describe('writeHooksJson', () => {
  it('updates a symlink target without replacing the hook config link', () => {
    const targetPath = join(tmpDir, 'dotfiles-hooks.json')
    writeFileSync(targetPath, '{"hooks":{}}\n')
    symlinkSync(targetPath, configPath)

    writeHooksJson(configPath, { hooks: { Stop: [] } })

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(targetPath, 'utf-8'))).toEqual({
      hooks: { Stop: [] }
    })
  })

  it('does not replace a dangling hook config symlink', () => {
    const targetPath = join(tmpDir, 'missing-dotfiles-hooks.json')
    symlinkSync(targetPath, configPath)

    expect(() => writeHooksJson(configPath, { hooks: { Stop: [] } })).toThrow()

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
    expect(existsSync(targetPath)).toBe(false)
  })

  it('keeps an owner-only config owner-only when it rewrites it', () => {
    writeFileSync(configPath, '{"hooks":{}}\n')
    chmodSync(configPath, 0o600)

    writeHooksJson(configPath, { hooks: { Stop: [] } })

    expect(statSync(configPath).mode & 0o777).toBe(0o600)
  })

  it('writes the config as formatted JSON', () => {
    const config: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'foo' }] }] }
    }
    writeHooksJson(configPath, config)
    const written = JSON.parse(readFileSync(configPath, 'utf-8'))
    expect(written).toEqual(config)
  })

  it('creates the directory if it does not exist', () => {
    const nested = join(tmpDir, 'sub', 'dir', 'settings.json')
    writeHooksJson(nested, {})
    expect(existsSync(nested)).toBe(true)
  })

  it('creates a .bak file from the previous content before overwriting', () => {
    const original: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'original' }] }] }
    }
    writeFileSync(configPath, `${JSON.stringify(original, null, 2)}\n`, 'utf-8')

    const updated: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'updated' }] }] }
    }
    writeHooksJson(configPath, updated)

    const bak = JSON.parse(readFileSync(`${configPath}.bak`, 'utf-8'))
    expect(bak).toEqual(original)
  })

  it('does not follow an existing .bak symlink', () => {
    const original = '{"hooks":{}}\n'
    const backupTarget = join(tmpDir, 'dotfiles-backup.json')
    writeFileSync(configPath, original, 'utf-8')
    writeFileSync(backupTarget, 'pristine backup target\n', 'utf-8')
    symlinkSync(backupTarget, `${configPath}.bak`)

    expect(() => writeHooksJson(configPath, { hooks: { Stop: [] } })).toThrow(
      'Refusing to overwrite symlinked backup'
    )

    expect(readFileSync(configPath, 'utf-8')).toBe(original)
    expect(lstatSync(`${configPath}.bak`).isSymbolicLink()).toBe(true)
    expect(readFileSync(backupTarget, 'utf-8')).toBe('pristine backup target\n')
  })

  it('does not create a .bak file when the config does not yet exist', () => {
    writeHooksJson(configPath, {})
    expect(existsSync(`${configPath}.bak`)).toBe(false)
  })

  it('is a no-op (does not rotate .bak) when the serialized content is unchanged', () => {
    const config: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'foo' }] }] }
    }
    writeHooksJson(configPath, config)
    // First write had no prior file, so no .bak should exist.
    expect(existsSync(`${configPath}.bak`)).toBe(false)

    // Writing identical content must not create or rotate the .bak file.
    writeHooksJson(configPath, config)
    expect(existsSync(`${configPath}.bak`)).toBe(false)

    // A second distinct write must still produce a .bak from the prior content,
    // proving the no-op only triggers on byte-identical content.
    const updated: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'bar' }] }] }
    }
    writeHooksJson(configPath, updated)
    const bak = JSON.parse(readFileSync(`${configPath}.bak`, 'utf-8'))
    expect(bak).toEqual(config)
  })

  it('updates the .bak file to the previous version on each write', () => {
    const v1: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'v1' }] }] }
    }
    const v2: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'v2' }] }] }
    }
    const v3: HooksConfig = {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'v3' }] }] }
    }

    writeHooksJson(configPath, v1)
    writeHooksJson(configPath, v2)
    writeHooksJson(configPath, v3)

    // .bak should hold v2 (the version before v3)
    const bak = JSON.parse(readFileSync(`${configPath}.bak`, 'utf-8'))
    expect(bak).toEqual(v2)
    // configPath should hold v3
    const current = JSON.parse(readFileSync(configPath, 'utf-8'))
    expect(current).toEqual(v3)
  })

  it('leaves no temp file behind if the rename fails', () => {
    // Why: verifies the atomic cleanup — if the rename cannot complete (here,
    // because the target is a directory that cannot be overwritten), the finally
    // block must remove the temp file so ~/.claude is not littered with orphans.
    const blockingDir = configPath
    mkdirSync(blockingDir)

    expect(() => writeHooksJson(blockingDir, { hooks: {} })).toThrow()

    const entries = readdirSync(tmpDir)
    expect(entries.filter((e) => e.endsWith('.tmp'))).toHaveLength(0)
  })
})

describe('createManagedCommandMatcher', () => {
  const match = createManagedCommandMatcher('claude-hook.sh')

  it('matches commands containing the agent-hooks/<scriptFileName> path', () => {
    expect(
      match('/bin/sh "/Users/alice/Library/Application Support/Quirky/agent-hooks/claude-hook.sh"')
    ).toBe(true)
    expect(match('/bin/sh "/some/other/location/agent-hooks/claude-hook.sh"')).toBe(true)
  })

  it('returns false for unrelated commands', () => {
    expect(match(undefined)).toBe(false)
    expect(match('')).toBe(false)
    expect(match('echo "user-authored hook"')).toBe(false)
    // Same filename but not under an agent-hooks/ directory — treat as
    // user-authored to avoid stomping on someone else's hook.
    expect(match('/bin/sh "/home/alice/scripts/claude-hook.sh"')).toBe(false)
  })

  it('does not match hooks for a different agent', () => {
    expect(match('/bin/sh "/path/agent-hooks/gemini-hook.sh"')).toBe(false)
  })

  it('matches the guarded launcher form so wrapped commands sweep correctly', () => {
    // Why: older guarded launchers used a single `-x` check. The sweep must
    // still recognize them or reinstalling would retain a stale duplicate.
    expect(
      match(
        'if [ -x "/Users/alice/Library/Application Support/Quirky/agent-hooks/claude-hook.sh" ]; then /bin/sh "/Users/alice/Library/Application Support/Quirky/agent-hooks/claude-hook.sh"; fi'
      )
    ).toBe(true)
  })

  it('matches the pre-default-form launcher so upgrades replace it instead of duplicating', () => {
    // Why: installs before the ${VAR-} conversion emitted bare $HOME. The sweep must
    // still recognize them, or an upgrade would leave the stale entry beside the new one.
    expect(
      match(
        'if [ -z "$HOME" ]; then :; else if [ -f "$HOME/.quirky/agent-hooks/claude-hook.sh" ]; then /bin/sh "$HOME/.quirky/agent-hooks/claude-hook.sh"; fi; fi'
      )
    ).toBe(true)
  })
})

describe('createManagedCommandMatcher on the earlier cross-platform launcher', () => {
  it('matches it so an upgrade replaces the installed entry', () => {
    const installed =
      'if [ -z "${HOME-}" ]; then :; else case "${OSTYPE-}" in msys*|cygwin*|win32*) "${HOME-}/.quirky/agent-hooks/claude-hook.cmd" ;; *) if [ -x "${HOME-}/.quirky/agent-hooks/claude-hook.sh" ]; then /bin/sh "${HOME-}/.quirky/agent-hooks/claude-hook.sh"; fi ;; esac; fi'
    const match = createManagedCommandMatcher('claude-hook.sh')

    expect(match(installed)).toBe(true)
    expect(
      removeManagedCommands([{ hooks: [{ type: 'command', command: installed }] }], match)
    ).toEqual([])
  })
})

describe('removeManagedCommands', () => {
  const match = createManagedCommandMatcher('copilot-hook.sh')

  it('preserves unrelated nested hooks while removing managed entries', () => {
    const cleaned = removeManagedCommands(
      [
        {
          hooks: [
            {
              type: 'command',
              command: '/bin/sh "/path/agent-hooks/copilot-hook.sh"'
            },
            { type: 'command', command: 'echo keep me' }
          ]
        }
      ],
      match
    )

    expect(cleaned).toEqual([{ hooks: [{ type: 'command', command: 'echo keep me' }] }])
  })

  it('removes exec-form hooks whose managed script path is an argument', () => {
    const cleaned = removeManagedCommands(
      [
        {
          hooks: [
            {
              type: 'command',
              command: '/bin/sh',
              args: ['/Users/alice/.quirky/agent-hooks/copilot-hook.sh']
            },
            { type: 'command', command: 'echo keep me' }
          ]
        }
      ],
      match
    )

    expect(cleaned).toEqual([{ hooks: [{ type: 'command', command: 'echo keep me' }] }])
  })

  it('preserves user hooks with malformed args fields', () => {
    const definitions = [
      {
        hooks: [
          {
            type: 'command' as const,
            command: 'echo keep me',
            args: 'not-an-array' as unknown as string[]
          },
          {
            type: 'command' as const,
            command: 'echo keep me too',
            args: [42] as unknown as string[]
          }
        ]
      }
    ]

    expect(removeManagedCommands(definitions, match)).toEqual(definitions)
  })
})

describe('hookDefinitionHasManagedCommand', () => {
  it('detects managed commands in direct and nested fields', () => {
    const match = createManagedCommandMatcher('copilot-hook.sh')

    expect(
      hookDefinitionHasManagedCommand(
        { bash: '/bin/sh "/Users/alice/Quirky/agent-hooks/copilot-hook.sh"' },
        match
      )
    ).toBe(true)
    expect(
      hookDefinitionHasManagedCommand(
        {
          hooks: [
            {
              type: 'command',
              command: '/bin/sh "/path/agent-hooks/copilot-hook.sh"'
            }
          ]
        },
        match
      )
    ).toBe(true)
    expect(
      hookDefinitionHasManagedCommand(
        {
          hooks: [
            {
              type: 'command',
              command: '/bin/sh',
              args: ['/Users/alice/.quirky/agent-hooks/copilot-hook.sh']
            }
          ]
        },
        match
      )
    ).toBe(true)
    expect(
      hookDefinitionHasManagedCommand(
        {
          hooks: [
            {
              type: 'command',
              command: 'echo no',
              args: 'not-an-array' as unknown as string[]
            }
          ]
        },
        match
      )
    ).toBe(false)
    expect(hookDefinitionHasManagedCommand({ bash: 'echo no' }, match)).toBe(false)
  })
})

describe('getSharedManagedScriptPath', () => {
  it("returns ~/.quirky/agent-hooks/<scriptFileName> rooted at the user's home", () => {
    expect(getSharedManagedScriptPath('claude-hook.sh')).toBe(
      join(homedir(), '.quirky', 'agent-hooks', 'claude-hook.sh')
    )
  })
})

describe('writeManagedScript', () => {
  it('repairs executable bits even when script content is unchanged', () => {
    const scriptPath = join(tmpDir, 'agent-hooks', 'claude-hook.sh')

    writeManagedScript(scriptPath, '#!/bin/sh\nexit 0\n')
    chmodSync(scriptPath, 0o644)

    writeManagedScript(scriptPath, '#!/bin/sh\nexit 0\n')

    expect(statSync(scriptPath).mode & 0o111).not.toBe(0)
  })
})

describe('wrapPosixHookCommand', () => {
  it('produces a guarded command that no-ops when the script is missing', () => {
    const cmd = wrapPosixHookCommand('/does/not/exist.sh')
    expect(cmd).toBe(
      `if ${PANE_GUARD} && [ -f '/does/not/exist.sh' ] && [ -r '/does/not/exist.sh' ] && [ -x '/does/not/exist.sh' ]; then /bin/sh '/does/not/exist.sh'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    )
  })

  it('escapes embedded single quotes so the wrapped command stays well-formed', () => {
    // Why: POSIX single-quote escape renders ' as '\''. Verify a path with an
    // embedded quote does not break out of the quoting and instead reaches
    // /bin/sh as a single argument.
    const cmd = wrapPosixHookCommand("/path/with'quote/x.sh")
    expect(cmd).toBe(
      `if ${PANE_GUARD} && [ -f '/path/with'\\''quote/x.sh' ] && [ -r '/path/with'\\''quote/x.sh' ] && [ -x '/path/with'\\''quote/x.sh' ]; then /bin/sh '/path/with'\\''quote/x.sh'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    )
  })

  it('can scope environment variables to the guarded script invocation', () => {
    const cmd = wrapPosixHookCommand('/does/not/exist.sh', {
      QUIRKY_COPILOT_HOOK_EVENT: 'UserPromptSubmit'
    })
    expect(cmd).toBe(
      `if ${PANE_GUARD} && [ -f '/does/not/exist.sh' ] && [ -r '/does/not/exist.sh' ] && [ -x '/does/not/exist.sh' ]; then QUIRKY_COPILOT_HOOK_EVENT='UserPromptSubmit' /bin/sh '/does/not/exist.sh'; else ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    )
  })

  it('returns exit code 0 when the script does not exist (no-op)', () => {
    const cmd = wrapPosixHookCommand('/does/not/exist.sh')
    const result = spawnSync('/bin/sh', ['-c', cmd])
    expect(result.status).toBe(0)
  })

  it('emits a fallback response before draining when the caller supplies one', () => {
    const cmd = wrapPosixHookCommand('/does/not/exist.sh', {}, { fallbackStdout: '{"a":"b"}' })
    expect(cmd).toBe(
      `if ${PANE_GUARD} && [ -f '/does/not/exist.sh' ] && [ -r '/does/not/exist.sh' ] && [ -x '/does/not/exist.sh' ]; then /bin/sh '/does/not/exist.sh'; else printf '%s\\n' '{"a":"b"}'; ${POSIX_HOOK_STDIN_DRAIN_COMMAND}; fi`
    )
  })

  it('writes the fallback response and still drains a large stdin payload', () => {
    const cmd = wrapPosixHookCommand('/does/not/exist.sh', {}, { fallbackStdout: '{"a":"b"}' })
    const result = spawnSync('/bin/sh', ['-c', cmd], {
      input: Buffer.alloc(1_000_000, 'x'),
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('{"a":"b"}\n')
  })

  it('runs the script instead of the fallback when the script is present', () => {
    const scriptPath = join(tmpDir, 'present-hook.sh')
    writeFileSync(scriptPath, "#!/bin/sh\nprintf 'from-script\\n'\n", { mode: 0o755 })
    const cmd = wrapPosixHookCommand(scriptPath, {}, { fallbackStdout: '{"a":"b"}' })
    const result = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', env: IN_PANE_ENV })
    expect(result.stdout).toBe('from-script\n')
  })

  it('drains stdin when a directory occupies the managed script path', () => {
    const scriptPath = join(tmpDir, 'directory-hook.sh')
    mkdirSync(scriptPath)
    const result = spawnSync('/bin/sh', ['-c', wrapPosixHookCommand(scriptPath)], {
      input: Buffer.alloc(1_000_000, 'x')
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
  })

  it.skipIf(process.getuid?.() === 0)(
    'drains stdin when the managed script is executable but unreadable',
    () => {
      const scriptPath = join(tmpDir, 'unreadable-hook.sh')
      writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', 'utf-8')
      chmodSync(scriptPath, 0o111)
      const result = spawnSync('/bin/sh', ['-c', wrapPosixHookCommand(scriptPath)], {
        input: Buffer.alloc(1_000_000, 'x')
      })

      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
    }
  )

  // Why: commit 4d618795 explicitly switched from `&& ... || true` (which
  // swallowed non-zero exits) to `if ... then ... fi` (which preserves the
  // script's exit code). This test guards against a future regression that
  // re-introduces the swallowing form.
  it('propagates the script exit code when the script runs and fails', () => {
    const scriptPath = join(tmpDir, 'fails.sh')
    writeFileSync(scriptPath, '#!/bin/sh\nexit 7\n', 'utf-8')
    chmodSync(scriptPath, 0o755)
    const cmd = wrapPosixHookCommand(scriptPath)
    const result = spawnSync('/bin/sh', ['-c', cmd], { env: IN_PANE_ENV })
    expect(result.status).toBe(7)
  })
})

describe('wrapRuntimeHomeHookCommand', () => {
  it('runs the managed script under HOME', () => {
    const command = wrapRuntimeHomeHookCommand('claude-hook')

    expect(command).toContain('/bin/sh "${HOME-}/.quirky/agent-hooks/claude-hook.sh"')
    expect(command).not.toContain('uname')
    expect(command).not.toMatch(/\/Users\/|\/home\//)
  })

  // Why: a static hook precheck (Grok) rejects the whole command on any bare reference it cannot
  // resolve, including one in a branch that platform never takes.
  it.each([
    ['default', undefined],
    ['neutral-json', { neutralJsonWhenMissing: true }]
  ])(
    'references every variable in default form (%s) so a static precheck cannot reject it',
    (_label, options) => {
      const command = wrapRuntimeHomeHookCommand('claude-hook', options)

      expect(findBareHookCommandVariables(command)).toEqual([])
    }
  )

  it('rejects a script base name that could inject shell syntax', () => {
    expect(() => wrapRuntimeHomeHookCommand('claude-hook; echo injected')).toThrow(
      'Invalid managed script base name'
    )
  })

  it('executes the destination HOME script', () => {
    const sourceHome = join(tmpDir, 'source profile')
    const destinationHome = join(tmpDir, "destination $HOME ' & profile")
    const sourceScriptDir = join(sourceHome, '.quirky', 'agent-hooks')
    const destinationScriptDir = join(destinationHome, '.quirky', 'agent-hooks')
    mkdirSync(sourceScriptDir, { recursive: true })
    mkdirSync(destinationScriptDir, { recursive: true })
    writeFileSync(join(destinationScriptDir, 'claude-hook.sh'), '#!/bin/sh\nexit 7\n', 'utf-8')
    writeFileSync(join(sourceScriptDir, 'claude-hook.sh'), '#!/bin/sh\nexit 9\n', 'utf-8')
    chmodSync(join(destinationScriptDir, 'claude-hook.sh'), 0o755)

    const result = spawnSync('/bin/sh', ['-c', wrapRuntimeHomeHookCommand('claude-hook')], {
      env: { ...IN_PANE_ENV, HOME: destinationHome }
    })

    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr.toString()).toBe(7)
  })

  it('drains stdin when HOME is unavailable', () => {
    const command = `unset HOME; ${wrapRuntimeHomeHookCommand('claude-hook')}`
    const result = spawnSync('/bin/sh', ['-c', command], {
      input: Buffer.alloc(1_000_000, 'x')
    })

    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
  })

  it('emits neutral JSON when a lifecycle script is missing', () => {
    const result = spawnSync(
      '/bin/sh',
      ['-c', wrapRuntimeHomeHookCommand('missing-quirky-hook', { neutralJsonWhenMissing: true })],
      {
        env: { ...process.env, HOME: tmpDir },
        input: Buffer.alloc(1_000_000, 'x')
      }
    )

    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr.toString()).toBe(0)
    expect(JSON.parse(result.stdout.toString().trim())).toEqual({})
  })
})

describe('buildPosixAgentHookPostCommand', () => {
  it('uses raw JSON only when the listener advertises support', () => {
    const command = buildPosixAgentHookPostCommand('claude').join('\n')

    expect(command).toContain('QUIRKY_AGENT_HOOK_TRANSPORT:-}')
    expect(command).toContain('raw-json-v1')
    expect(command).toContain('command -v base64')
    expect(command).toContain('command -v tr')
    expect(command).toContain('Content-Type: application/json')
    expect(command).toContain('X-Quirky-Agent-Hook-Meta-Encoding: base64')
    expect(command).toContain('X-Quirky-Agent-Hook-Meta: ${quirky_hook_metadata}')
    expect(command).toContain("printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s'")
    expect(command).toContain('$QUIRKY_PANE_KEY')
    expect(command).toContain('$QUIRKY_WORKTREE_ID')
    expect(command).toContain('--data-binary @-')
    expect(command).toContain('Content-Type: application/x-www-form-urlencoded')
    expect(command).toContain('--data-urlencode "payload@-"')
  })
})
