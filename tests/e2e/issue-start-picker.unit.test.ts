// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { panelMessages } from '../../plugins/issues/src/ui/messages.js'
import { providerStart } from '../../plugins/issues/src/ui/provider-start.js'
import { startReason, startReview } from '../../plugins/issues/src/ui/start-review.js'

type Input = Record<string, unknown>
const definition = (id: string, title: string) => ({
  id,
  title,
  revision: 1,
  digest: 'a'.repeat(64)
})
const FIX = definition('bug-fix', 'Bug fix')
const BLANK = definition('blank', 'Blank')

async function open(
  reply: (name: string, input: Input) => unknown,
  workspaces = ['folder:notes', 'folder:other']
) {
  const message = vi.fn()
  let work: Promise<unknown> = Promise.resolve()
  const view = providerStart(
    {
      call: async (name: string, input: Input = {}) =>
        name === 'start.options' ? { workstreams: null, pipelines: null } : reply(name, input),
      perform: (action: () => Promise<unknown>) => {
        work = action().catch((error: Error) => message(error.message, true))
      },
      render: vi.fn(),
      message,
      id: 'SRV-1',
      project: { name: 'Notes', workspaces }
    },
    { uid: 'uid-1', revision: 1 }
  )
  document.body.replaceChildren(view.node)
  await view.load()
  const select = (name: string) =>
    view.node.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!
  const button = (label: string) =>
    [...view.node.querySelectorAll('button')].find((node) => node.textContent === label)!
  return {
    node: view.node,
    message,
    select,
    button,
    choose(name: string, value: string) {
      select(name).value = value
      select(name).dispatchEvent(new Event('change'))
    },
    async press(label: string) {
      button(label).click()
      await work
    },
    titles: () => [...select('definition').options].map((option) => option.textContent)
  }
}

it('draws the Workstream form while Pipelines has not answered', async () => {
  const view = await open(() => new Promise(() => {}))

  expect(view.select('provider').value).toBe('quirky.workstreams')
  expect(view.button('Review start').disabled).toBe(false)
  view.choose('provider', 'quirky.pipelines')
  expect(view.node.textContent).toContain('Loading pipelines…')
  expect(view.button('Review start').disabled).toBe(true)
})

it('offers only the pipelines the chosen workspace can run', async () => {
  const view = await open((_name, input) => ({
    items: [FIX, BLANK],
    cursor: null,
    blocked: input.workspace === 'folder:notes' ? [FIX.id] : [FIX.id, BLANK.id]
  }))
  view.choose('provider', 'quirky.pipelines')
  await vi.waitFor(() => expect(view.titles()).toEqual(['Blank']))

  view.choose('workspace', 'folder:other')

  await vi.waitFor(() => expect(view.select('provider').value).toBe('quirky.workstreams'))
  expect(view.node.textContent).toContain(
    'Pipelines unavailable. No pipeline can run in this workspace.'
  )
  const option = view.select('provider').querySelector<HTMLOptionElement>('[value$="pipelines"]')!
  expect(option.disabled).toBe(true)
  view.choose('workspace', 'folder:notes')
  await vi.waitFor(() => expect(option.disabled).toBe(false))
})

it('keeps the keyboard in the list after More pipelines and says it grew', async () => {
  const view = await open((_name, input) => ({
    items: input.cursor ? [BLANK] : [FIX],
    cursor: input.cursor ? null : 'bug-fix',
    blocked: []
  }))
  view.choose('provider', 'quirky.pipelines')
  await vi.waitFor(() => expect(view.titles()).toEqual(['Bug fix']))
  view.button('More pipelines').focus()

  await view.press('More pipelines')

  expect(view.titles()).toEqual(['Bug fix', 'Blank'])
  expect(document.activeElement).toBe(view.select('definition'))
  expect(view.message).toHaveBeenLastCalledWith('2 pipelines listed.')
})

it('says why a plan was refused and reads the edited pipeline again', async () => {
  let digest = 'a'.repeat(64)
  const planned: Input[] = []
  const view = await open((name, input) => {
    if (name === 'pipeline.list') {
      return { items: [{ ...FIX, digest }], cursor: null, blocked: [] }
    }
    planned.push(input)
    digest = 'b'.repeat(64)
    throw Object.assign(new Error('raw'), { reason: 'definition_mismatch' })
  })
  view.choose('provider', 'quirky.pipelines')
  await vi.waitFor(() => expect(view.button('Review start').disabled).toBe(false))

  await view.press('Review start')
  expect(view.message).toHaveBeenLastCalledWith('This pipeline changed. Choose it again.', true)
  await view.press('Review start')

  expect(planned).toMatchObject([
    { definition: { digest: 'a'.repeat(64) }, title: 'Bug fix' },
    { definition: { digest: 'b'.repeat(64) } }
  ])
})

it('names the pipeline in the review', () => {
  const review = startReview(
    { name: 'Notes' },
    {
      provider: 'quirky.pipelines',
      workspace: 'folder:notes',
      tracker: { id: 'SRV-1' },
      brief: 'Do the work',
      title: 'Bug fix',
      definition: { id: 'bug-fix' }
    }
  )
  review.querySelector('details')!.remove()

  expect(review.textContent).toContain('Pipeline: Bug fix')
})

it.each(['es', 'fr', 'ja', 'ko', 'zh'])('names a workstream one way in %s', (language) => {
  const { t } = panelMessages(language)

  expect(t('Workstream or pipeline').toLocaleLowerCase()).toContain(
    t('Workstream').toLocaleLowerCase()
  )
})

it('says an unconfirmed start in words', () => {
  expect(startReason('quirky.pipelines', 'outcome_unknown')).toBe(
    'Quirky could not confirm the start.'
  )
})
