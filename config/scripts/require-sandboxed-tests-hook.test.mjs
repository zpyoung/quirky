import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const HOOK = path.resolve(import.meta.dirname, '../../.claude/hooks/require-sandboxed-tests.mjs')
const DOCUMENTED =
  'QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts'

function decide(command) {
  const env = { ...process.env }
  // the guard switches itself off when the variable is set in its own environment
  delete env.QUIRKY_ALLOW_LOCAL_TESTS
  const output = execFileSync('node', [HOOK], {
    input: JSON.stringify({ tool_input: { command } }),
    env
  }).toString()
  return output.includes('"permissionDecision":"deny"') ? 'deny' : 'allow'
}

describe('require-sandboxed-tests hook', () => {
  it.each([
    `${DOCUMENTED} src/main/a.test.ts`,
    `${DOCUMENTED} src/renderer/b.test.tsx 2>&1 | tail -20`,
    `cd src && ${DOCUMENTED} config/scripts/c.test.mjs | grep -E "x|y"`
  ])('allows the documented single-file run: %s', (command) => {
    expect(decide(command)).toBe('allow')
  })

  it.each([
    'cat <<EOF\npnpm test\nEOF',
    'cat <<-"EOF"\n\t$(pnpm test)\n\tEOF',
    "cat <<ONE <<'TWO'\npnpm test\nONE\n$(pnpm test)\nTWO"
  ])('ignores literal here-doc data: %s', (command) => {
    expect(decide(command)).toBe('allow')
  })

  it.each([
    'cat <<EOF\n$(pnpm test)\nEOF',
    "cat <<'EOF'\npnpm test\nEOF\npnpm test",
    'cat <<<EOF\npnpm test'
  ])('continues inspecting commands around here-doc data: %s', (command) => {
    expect(decide(command)).toBe('deny')
  })

  it.each([
    `(${DOCUMENTED} src/main | tail)`,
    `(pnpm exec vitest run src/a.test.ts | tail)`,
    `for f in a b; do ${DOCUMENTED} $f; done`,
    `if true; then pnpm vitest; fi`,
    `echo $(pnpm exec vitest run)`,
    `${DOCUMENTED} src/a.test.ts src/b.test.ts`,
    `${DOCUMENTED} 'src/**/*.test.ts'`,
    `${DOCUMENTED} src/a.test.ts --watch`,
    'pnpm exec vitest run --config config/vitest.config.ts src/a.test.ts',
    'QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm test'
  ])('denies anything broader or hidden in a compound command: %s', (command) => {
    expect(decide(command)).toBe('deny')
  })
})
