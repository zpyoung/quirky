import { expect, it } from 'vitest'
import { CLAUDE_SIGN_IN_RUNTIME_CAPABILITY } from './account-runtime-capabilities'
import { RUNTIME_CAPABILITIES } from './protocol-version'

it('advertises the Claude sign-in the CLI needs before it starts a login', () => {
  expect([...RUNTIME_CAPABILITIES]).toContain(CLAUDE_SIGN_IN_RUNTIME_CAPABILITY)
})
