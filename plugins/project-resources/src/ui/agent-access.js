import { invoke } from '@quirky/plugin-sdk/panel'
import { copyText } from '@quirky/plugin-sdk/copy-text'
import { element, button } from './panel-element.js'
import { refusalMessage } from './refusal-messages.js'

const POLICIES = ['required', 'on-demand', 'reference', 'evidence', 'human-only']

const operationId = () => crypto.randomUUID()

/**
 * What agents receive for this project, and the agent suggestions waiting for a decision.
 * The manifest is resolved fresh on every load. A suggestion is only a draft until the
 * person accepts exactly what is shown here.
 */
export function createAgentAccess(panel, root) {
  const { t, unreachable, state } = panel
  let turn = 0
  let editingId = null

  const say = (message, problem = false) => {
    const live = document.querySelector('#feedback')
    if (live) {
      live.textContent = message
      live.classList.toggle('problem', problem)
    }
  }

  async function ask(command, input, quiet = false) {
    try {
      const answer = await invoke(command, input)
      return answer
    } catch {
      // Background resolution stays silent: the shared feedback line belongs to the
      // row being edited, and a failed manifest read must not shadow its problem text.
      if (!quiet) {
        say(t(unreachable), true)
      }
      return null
    }
  }

  async function act(command, input) {
    const answer = await ask(command, { projectKey: state.key, ...input })
    if (!answer) {
      return false
    }
    if (!answer.ok) {
      say(t(refusalMessage(answer.code)), true)
      await load(state.key)
      return false
    }
    return true
  }

  async function refresh() {
    await panel.show(state.key, state.collectionId, state.only, state.attention, state.home)
  }

  function policySelect(current, change) {
    const select = element(
      'select',
      { 'aria-label': t('Agent policy'), change },
      ...POLICIES.map((policy) =>
        element(
          'option',
          { value: policy, ...(policy === current ? { selected: true } : {}) },
          t(policy)
        )
      )
    )
    return select
  }

  const originOf = (author) => {
    const channel =
      author.via === 'desktop' || (author.via === undefined && author.kind === 'desktop')
        ? ''
        : author.via === 'local-runtime'
          ? ` (${t('local runtime')})`
          : ` (${t('agent tools')})`
    return `${t('From')}: ${author.name}${channel}`
  }

  function suggestionRow(suggestion, titles, collections, canEdit) {
    const { payload } = suggestion
    const collection = payload.suggestedCollectionId
      ? collections.find((one) => one.id === payload.suggestedCollectionId)
      : null
    const sources = payload.sources
      .map((source) => titles.get(source.resourceId) ?? source.resourceId)
      .join(', ')
    const head = element(
      'p',
      { class: 'agent-suggestion-purpose' },
      `${payload.purpose} — ${sources}`
    )
    const meta = element(
      'p',
      { class: 'hint' },
      [
        payload.retain === 'guidance' ? t('Guidance') : t('Reference'),
        collection ? `${t('Collection')}: ${collection.name}` : null,
        originOf(suggestion.author),
        `${t('Expires')} ${new Date(suggestion.expiresAt).toLocaleDateString()}`
      ]
        .filter(Boolean)
        .join(' · ')
    )
    const children = [
      head,
      element('p', { class: 'agent-suggestion-rationale' }, payload.rationale),
      meta,
      ...(payload.retain === 'guidance'
        ? [
            element(
              'p',
              { class: 'hint agent-knowledge-handoff' },
              t('Validated knowledge is reviewed in Pi-Bolt chats.')
            )
          ]
        : [])
    ]
    if (!canEdit) {
      return element('li', { class: 'agent-suggestion' }, ...children)
    }
    if (editingId === suggestion.id) {
      const purpose = element('textarea', { rows: 2, maxlength: 300 }, payload.purpose)
      const rationale = element('textarea', { rows: 3, maxlength: 2000 }, payload.rationale)
      children.push(
        element(
          'form',
          {
            class: 'agent-suggestion-edit',
            submit: async (event) => {
              event.preventDefault()
              const ok = await act('suggestions.edit', {
                operationId: operationId(),
                id: suggestion.id,
                expectedRevision: suggestion.revision,
                digest: suggestion.digest,
                payload: {
                  ...payload,
                  purpose: purpose.value.trim(),
                  rationale: rationale.value.trim()
                }
              })
              if (ok) {
                editingId = null
                await refresh()
              }
            }
          },
          element('label', { class: 'field' }, element('span', {}, t('Purpose')), purpose),
          element('label', { class: 'field' }, element('span', {}, t('Why')), rationale),
          element(
            'div',
            { class: 'actions' },
            button(t('Save changes'), 'save-suggestion', null, { type: 'submit' }),
            button(t('Cancel'), 'cancel-suggestion', () => {
              editingId = null
              void load(state.key)
            })
          )
        )
      )
      return element('li', { class: 'agent-suggestion' }, ...children)
    }
    const decide = (command) => async () => {
      const base = {
        operationId: operationId(),
        id: suggestion.id,
        expectedRevision: suggestion.revision
      }
      const input =
        command === 'suggestions.delete'
          ? base
          : {
              ...base,
              digest: suggestion.digest,
              ...(command === 'suggestions.accept' && collection
                ? { collectionRevision: collection.revision }
                : {})
            }
      const ok = await act(command, input)
      if (ok) {
        await refresh()
      }
    }
    children.push(
      element(
        'div',
        { class: 'actions' },
        button(t('Accept'), 'accept-suggestion', decide('suggestions.accept'), {
          class: 'primary'
        }),
        button(t('Edit'), 'edit-suggestion', () => {
          editingId = suggestion.id
          void load(state.key)
        }),
        button(t('Decline'), 'decline-suggestion', decide('suggestions.decline')),
        button(t('Delete'), 'delete-suggestion', decide('suggestions.delete'))
      )
    )
    return element('li', { class: 'agent-suggestion' }, ...children)
  }

  function render(data, canEdit) {
    const { manifest, items: suggestions, collections, defaultPolicy } = data
    const titles = new Map(manifest.items.map((item) => [item.resourceId, item.title]))
    const pending = suggestions.filter((one) => one.state === 'pending')
    const decided = suggestions.filter((one) => one.state !== 'pending')
    const heading = element('h2', {}, t('Agent access'))
    const intro = element(
      'p',
      { class: 'hint' },
      t(
        'Chosen by policy for each task. Human-only resources send nothing to agents, not even their names.'
      )
    )
    const children = [heading, intro]
    if (canEdit) {
      children.push(
        element(
          'label',
          { class: 'field' },
          element('span', {}, t('Default policy')),
          policySelect(defaultPolicy?.policy ?? 'human-only', async (event) => {
            if (
              await act('policies.setDefault', {
                operationId: operationId(),
                policy: event.target.value
              })
            ) {
              await refresh()
            }
          })
        )
      )
    }
    const list = element(
      'ul',
      { class: 'agent-manifest' },
      ...manifest.items.map((item) => {
        const parts = [
          item.policy,
          item.disposition,
          item.reason ? t(item.reason) : null,
          item.evidence ? `${t('Exact copy')} ${item.evidence.id}` : null,
          item.handle ? `${t('Handle')} ${item.handle}` : null,
          `${item.deliveredBytes} / ${item.readCostBytes} B`
        ].filter(Boolean)
        const row = element(
          'li',
          { class: 'agent-manifest-item' },
          element('span', { class: 'agent-manifest-title' }, item.title),
          element('span', { class: 'hint' }, parts.join(' · '))
        )
        if (canEdit) {
          row.append(
            policySelect(item.policy, async (event) => {
              if (
                await act('policies.setOverride', {
                  operationId: operationId(),
                  scopeKind: 'resource',
                  scopeId: item.resourceId,
                  policy: event.target.value
                })
              ) {
                await refresh()
              }
            })
          )
        }
        return row
      })
    )
    children.push(
      element('h3', {}, t('Suggested by agents')),
      element(
        'ul',
        { class: 'agent-suggestions' },
        ...pending.map((one) => suggestionRow(one, titles, collections, canEdit))
      )
    )
    if (pending.length === 0) {
      children.push(element('p', { class: 'hint' }, t('No suggestions waiting.')))
    }
    if (decided.length > 0) {
      children.push(
        element('h3', {}, t('Decided')),
        element(
          'ul',
          { class: 'agent-suggestions decided' },
          ...decided.map((one) => {
            const row = element(
              'li',
              { class: 'agent-suggestion' },
              element('span', {}, `${one.payload.purpose} — ${t(one.state)}`),
              element('p', { class: 'hint' }, originOf(one.author))
            )
            if (canEdit && one.state === 'accepted' && one.payload.retain === 'guidance') {
              row.append(
                element(
                  'p',
                  { class: 'hint agent-knowledge-handoff' },
                  t('Validated knowledge is reviewed in Pi-Bolt chats.')
                ),
                button(t('Copy for knowledge review'), 'copy-knowledge-review', async () => {
                  const key = state.key
                  const at = turn
                  const answer = await ask(
                    'suggestions.knowledgeCopy',
                    {
                      projectKey: key,
                      operationId: operationId(),
                      id: one.id,
                      expectedRevision: one.revision,
                      digest: one.digest
                    },
                    true
                  )
                  // A result from a superseded load (scope left, grant lost, or
                  // A-to-B-to-A) is stale even under the same key: never show it,
                  // and never copy from it.
                  if (state.key !== key || turn !== at) {
                    return
                  }
                  if (!answer) {
                    say(t(unreachable), true)
                    return
                  }
                  if (!answer.ok) {
                    await refresh()
                    if (state.key === key) {
                      say(t(refusalMessage(answer.code)), true)
                    }
                    return
                  }
                  if (copyText(answer.value.text)) {
                    say(t('Copied.'))
                  } else {
                    say(t(unreachable), true)
                  }
                })
              )
            }
            return row
          })
        )
      )
    }
    children.push(list)
    root.replaceChildren(...children)
    root.hidden = false
  }

  /** Privileged state goes at once: suggestions, preview metadata and titles must not
   *  survive a grant loss, a scope change or a failed read while a reload is pending. */
  function clear() {
    turn += 1
    if (root) {
      root.replaceChildren()
      root.hidden = true
    }
  }

  async function load(key) {
    clear()
    const at = turn
    if (!key || state.home || !root) {
      return
    }
    const [manifestAnswer, suggestionAnswer, collectionAnswer] = await Promise.all([
      ask('manifest.read', { projectKey: key }, true),
      ask('suggestions.list', { projectKey: key }, true),
      ask('collections.list', { projectKey: key }, true)
    ])
    if (at !== turn || key !== state.key || !manifestAnswer || !suggestionAnswer) {
      return
    }
    if (!manifestAnswer.ok || !suggestionAnswer.ok) {
      root.hidden = true
      return
    }
    render(
      {
        manifest: manifestAnswer.value.manifest,
        items: suggestionAnswer.value.items,
        collections: collectionAnswer?.ok ? (collectionAnswer.value.items ?? []) : [],
        defaultPolicy: manifestAnswer.value.default
      },
      Boolean(state.canEdit)
    )
  }

  return { load, clear }
}
