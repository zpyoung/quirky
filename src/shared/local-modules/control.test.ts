import { describe, expect, it } from 'vitest'
import { LocalModuleCommandSchema } from './control'

const attach = {
  action: 'attach',
  root: '/worktrees/feature branch',
  selection: 'src/widget library/*.tsx'
} as const
const replacement = { ...attach, replaceId: 'binding-1', expectedRevision: 0 } as const

describe('LocalModuleCommandSchema', () => {
  it.each([
    attach,
    replacement,
    { ...attach, action: 'preview' },
    { ...attach, action: 'preview', replaceId: 'binding-1' },
    { ...attach, action: 'preview', expectedRevision: 0 },
    { ...replacement, action: 'preview' },
    { action: 'detach', id: 'binding-1', cascade: true }
  ])('accepts %j unchanged without approval data', (command) => {
    expect(LocalModuleCommandSchema.parse(command)).toEqual(command)
  })

  it.each([
    ['root', `/${'a'.repeat(4095)}`],
    ['selection', 'a'.repeat(4096)],
    ['replaceId', 'a'.repeat(128)]
  ])('bounds the %s field in broker requests', (field, value) => {
    const command = { ...replacement, [field]: value }
    expect(LocalModuleCommandSchema.parse(command)).toEqual(command)
    expect(LocalModuleCommandSchema.safeParse({ ...command, [field]: `${value}a` }).success).toBe(
      false
    )
  })

  it.each([
    ['a null command', null],
    ['an array command', [{ action: 'status' }]],
    ['a missing action', {}],
    ['a missing selection', { action: 'attach', root: attach.root }],
    ['an empty root', { ...attach, root: '' }],
    ['a blank root', { ...attach, root: ' \u00a0 ' }],
    ['a root with a control character', { ...attach, root: '/worktrees/bad\0path' }],
    ['an object selection', { ...attach, selection: { path: attach.selection } }],
    ['a blank selection', { ...attach, selection: '   ' }],
    ['a selection with a control character', { ...attach, selection: 'src/widget\nlibrary/*.tsx' }],
    ['an empty replacement ID', { ...replacement, replaceId: '' }],
    [
      'a preview replacement ID with spaces',
      { ...attach, action: 'preview', replaceId: 'binding 1' }
    ],
    ['a replacement ID without a revision on attach', { ...attach, replaceId: 'binding-1' }],
    ['a revision without a replacement ID on attach', { ...attach, expectedRevision: 0 }],
    ['a string revision', { ...replacement, expectedRevision: '1' }],
    ['a negative revision', { ...replacement, expectedRevision: -1 }],
    ['a fractional revision', { ...replacement, expectedRevision: 0.5 }],
    ['an imprecise revision', { ...replacement, expectedRevision: Number.MAX_SAFE_INTEGER + 1 }],
    ['a string cascade flag', { action: 'detach', id: 'binding-1', cascade: 'true' }],
    ['a blank detach ID', { action: 'detach', id: '   ' }],
    ['a missing rollback ID', { action: 'rollback' }],
    ['a rollback ID with a control character', { action: 'rollback', id: 'binding-1\n' }],
    ['an empty resume ID', { action: 'resume', id: '' }],
    ['an oversized resume ID', { action: 'resume', id: 'a'.repeat(129) }],
    ['a binding ID on reset', { action: 'reset', id: 'binding-1' }],
    ['a numeric mode flag', { action: 'mode', enabled: 1 }]
  ])('rejects %s', (_label, command) => {
    expect(LocalModuleCommandSchema.safeParse(command).success).toBe(false)
  })

  it.each([
    ['a grant action', { ...attach, action: 'grant' }],
    ['a caller approval flag', { ...attach, approved: true }],
    ['a caller approval token', { ...attach, approvalToken: 'claimed-token' }],
    ['caller-supplied privileges', { ...attach, privileges: ['renderer'] }],
    ['an inherited approval', { __proto__: { approved: true }, ...attach }],
    ['an own prototype key', { ...attach, ['__proto__']: { approved: true } }]
  ])('rejects %s', (_label, command) => {
    expect(LocalModuleCommandSchema.safeParse(command).success).toBe(false)
  })
})
