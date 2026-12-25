export function label(tag, text) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

export function cost(value) {
  if (!value || value.micros === null) {
    return value?.quality === 'partial' ? 'Multiple currencies' : 'Cost unavailable'
  }
  const amount = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: value.currency,
    maximumFractionDigits: 6
  }).format(Number(value.micros) / 1000000)
  return `${amount} · ${value.quality}`
}

function sessionLine(session) {
  const line = document.createElement('p')
  const { attempt, role, outcome, agent, model, startedAt, endedAt, sessionId } = session
  line.append(
    label('strong', `Attempt ${attempt ?? 'unknown'} · ${role} · ${outcome}`),
    label('small', [agent, model, cost(session.cost)].filter(Boolean).join(' · ')),
    label(
      'small',
      new Date(startedAt).toLocaleString() +
        (endedAt ? ` – ${new Date(endedAt).toLocaleString()}` : '')
    ),
    label('small', `Session ${sessionId}`)
  )
  return line
}

function* detailLines({ gates = [], moreGates, checks = [], sessions = [], decisions = [] }) {
  yield* sessions.map(sessionLine)
  for (const { attempt, outcome, diagnostic } of checks) {
    yield label('div', [`Gate ${attempt}`, outcome, diagnostic].filter(Boolean).join(' · '))
  }
  for (const { kind, state, by, optionId } of decisions) {
    yield label('div', [kind, state, by, optionId].filter(Boolean).join(' · '))
  }
  if (!checks.length) {
    yield label('div', `Gates · ${gates.join(', ') || 'No results'}${moreGates ? ' …' : ''}`)
  }
}

function stageArticle({ summary, detail }) {
  const item = document.createElement('article')
  item.append(
    label('strong', `${summary.stageId} · ${summary.status}`),
    label('small', `Attempts ${summary.attempts} · Round ${summary.round}`),
    label('small', cost(summary.cost))
  )
  if (summary.status === 'waiting-on-you') {
    item.append(label('p', 'This stage needs a decision before work can continue.'))
  }
  if (summary.status === 'checking-gate') {
    item.append(label('p', 'Waiting for gate results.'))
  }
  if (detail) {
    item.append(...detailLines(detail))
  } else {
    item.append(label('small', 'Loading sessions and checks…'))
  }
  return item
}

const contents = new WeakMap()

/** Replaces only the stages that changed, so an update never moves what is being read. */
export function showStages(list, stages) {
  stages.forEach((stage, index) => {
    const content = JSON.stringify(stage)
    const held = list.children[index]
    if (held && contents.get(held) === content) {
      return
    }
    const item = stageArticle(stage)
    contents.set(item, content)
    if (held) {
      held.replaceWith(item)
    } else {
      list.append(item)
    }
  })
  while (list.children.length > stages.length) {
    list.lastElementChild.remove()
  }
}

export function showRunHeader(header, run) {
  const nodes = [label('h2', 'Stages'), label('small', run.runId)]
  if (run.definition) {
    const { kind, id } = run.definition
    nodes.push(
      label(
        'small',
        [`Definition · ${kind} ${id.slice(0, 12)}`, run.coverage && `${run.coverage} history`]
          .filter(Boolean)
          .join(' · ')
      )
    )
  }
  header.replaceChildren(...nodes)
}
