import { expect, it } from 'vitest'
import { PAGE, prepareResourceCommands } from './fixtures/command-caller'
import {
  agent,
  preparePresets,
  presetOf,
  resource,
  stepId,
  terminal
} from './fixtures/saved-presets'
import { presetDefinitionSchema, requireSavable, type PresetDefinition } from './workspace-preset'

const mac = prepareResourceCommands()
const { inStores, saveTarget } = preparePresets(mac)

const LINK = { id: 'res_1', binding: { revision: 1, sourceRevision: null, boundAt: 0 } }
const accepts = (definition: unknown) => presetDefinitionSchema.safeParse(definition).success

it('keeps the order and the choices of its steps', () => {
  const definition = presetOf(terminal(3), resource(1, LINK, { required: true }), agent(2))
  expect(presetDefinitionSchema.parse(JSON.parse(JSON.stringify(definition)))).toEqual(definition)
})

it.each([
  ['command', 'npm start'],
  ['env', { TOKEN: 'a' }],
  ['cwd', '/work/app'],
  ['goal', 'Fix the login page'],
  ['prompt', 'Fix the login page'],
  ['permissionMode', 'full-access'],
  ['url', PAGE]
])('refuses a step that also holds %s, and never drops it in silence', (name, value) => {
  for (const step of [resource(1, LINK), terminal(1), agent(1)]) {
    expect(accepts(presetOf(step))).toBe(true)
    expect(accepts(presetOf({ ...step, [name]: value }))).toBe(false)
  }
  expect(accepts({ ...presetOf(terminal(1)), [name]: value })).toBe(false)
})

it.each([
  ['no steps', presetOf()],
  ['more than 20 steps', presetOf(...Array.from({ length: 21 }, (_, index) => terminal(index)))],
  ['one resource twice', presetOf(resource(1, LINK), resource(2, LINK))],
  ['one step twice', presetOf(terminal(1), agent(1))],
  ['another version', { ...presetOf(terminal(1)), version: 2 }],
  ['another shell', { version: 1, steps: [{ ...terminal(1), profile: 'fish' }] }],
  ['a loop', { version: 1, steps: [{ ...agent(1), target: 'loop' }] }],
  ['an ID of its own making', presetOf({ ...terminal(1), id: 'step_1' })]
])('refuses %s', (_name, definition) => {
  expect(accepts(definition)).toBe(false)
})

const save = (definition: PresetDefinition, before: PresetDefinition | null = null, name = 'QA') =>
  inStores(({ resources }) =>
    requireSavable({ name, definition }, before, (id) => resources.find(id))
  )
const refusal = (code: string) => expect.objectContaining({ code })

it('refuses a credential in a name or in a title', () => {
  const token = `ghp_${'a'.repeat(30)}`
  expect(() => save(presetOf(terminal(1)), null, token)).toThrow(refusal('credentials_refused'))
  expect(() => save(presetOf({ ...terminal(1), title: token }))).toThrow(
    refusal('credentials_refused')
  )
  expect(() => save(presetOf({ ...agent(1), agent: token }))).toThrow(
    refusal('credentials_refused')
  )
  expect(() => save(presetOf(terminal(1), agent(2)))).not.toThrow()
})

it("doesn't let an earlier step stand for something else", async () => {
  const guide = await saveTarget({ kind: 'url', url: PAGE })
  const other = await saveTarget({ kind: 'url', url: `${PAGE}/2` })
  const before = presetOf(resource(1, guide), terminal(2), agent(3))
  for (const step of [
    resource(1, other),
    terminal(1),
    agent(2),
    agent(3, { agent: 'codex' }),
    { ...agent(3), target: 'investigation' as const }
  ]) {
    expect(() => save(presetOf(step), before), step.id).toThrow(refusal('invalid_argument'))
  }
  const renamed = { ...terminal(2, { required: true }), title: 'Logs' }
  expect(() =>
    save(presetOf(renamed, resource(1, guide), resource(4, other)), before)
  ).not.toThrow()
})

it('only takes resources that a preset can open', async () => {
  const targets: [object, boolean][] = [
    [{ kind: 'url', url: PAGE }, true],
    [{ kind: 'tracker', url: 'https://github.com/acme/app/issues/3' }, true],
    [{ kind: 'project-path', path: 'plan.md', item: 'file' }, true],
    [{ kind: 'project-path', path: 'docs/plan.md' }, true],
    [{ kind: 'project-path', path: 'docs', item: 'folder' }, false],
    [{ kind: 'external-item', handle: 'handle-1', name: 'Budget', item: 'file' }, false],
    [{ kind: 'snippet', text: 'npm test' }, false]
  ]
  for (const [target, isAccepted] of targets) {
    const entry = await saveTarget(target)
    const attempt = expect(() => save(presetOf(resource(1, entry))), JSON.stringify(target))
    if (isAccepted) {
      attempt.not.toThrow()
    } else {
      attempt.toThrow(refusal('invalid_argument'))
    }
  }
})

it('keeps a step whose resource was deleted, but never adds one', async () => {
  const guide = await saveTarget({ kind: 'url', url: PAGE })
  const before = presetOf(resource(1, guide))
  inStores(({ resources }) => resources.remove(guide.id))
  expect(() => save(presetOf(terminal(2), resource(1, guide)), before)).not.toThrow()
  expect(() => save(before)).toThrow(refusal('not_found'))
})

it("refuses a binding that the resource hasn't had", async () => {
  const guide = await saveTarget({ kind: 'url', url: PAGE })
  const ahead = { ...resource(1, guide), id: stepId(1), bindingRevision: 2 }
  expect(() => save(presetOf(ahead))).toThrow(refusal('invalid_argument'))
})
