import { el, facts, table } from './element.js'

const identifier = (value) => el('span', { class: 'identifier' }, value)
const list = (items) =>
  el(
    'ul',
    {},
    items.map((item) => el('li', {}, item))
  )

function mapFacts(map, { t, time }) {
  return facts([
    [t('map'), `${map.id} · ${t('revisionNumber', { revision: map.revision })}`],
    [t('reviewedAt'), identifier(map.sourceRevision.slice(0, 12))],
    [t('mapFile'), identifier(map.path)],
    map.integrationRef && [t('comparedWith'), identifier(map.integrationRef)],
    [t(map.state === 'adopted' ? 'acceptedBy' : 'proposedBy'), `${map.actor}, ${time(map.at)}`]
  ])
}

function behaviors(map, { t }) {
  return table(
    `${t('behaviors')}: ${map.id}`,
    [t('behavior'), t('domain'), t('writer'), t('allowedSeconds')],
    map.mechanisms.map((entry) => [
      el('div', {}, entry.behavior, el('br'), identifier(entry.id)),
      entry.domain,
      list(entry.modules.map(identifier)),
      entry.exceptions.length === 0
        ? t('none')
        : list(
            entry.exceptions.map(({ approvedBy, rationale, paths }) =>
              el('span', {}, `${approvedBy}: ${rationale} `, list(paths.map(identifier)))
            )
          )
    ])
  )
}

export function proposalSections(data, context) {
  const { t, canManage, button, act } = context
  return data.maps
    .filter(({ state }) => state === 'proposed')
    .map((map) =>
      el(
        'section',
        { 'aria-label': t('proposedMap') },
        el('h2', {}, t('proposedMap')),
        el('p', { class: 'muted' }, t('proposedMapNote')),
        mapFacts(map, context),
        table(
          t('proposedDomains'),
          [t('domain'), t('files')],
          map.domains.map(({ label, roots }) => [label, list(roots.map(identifier))])
        ),
        behaviors(map, context),
        canManage
          ? el(
              'div',
              { class: 'actions' },
              button(`accept:${map.memberKey}`, t('acceptMap'), () =>
                act({ action: 'map.accept', memberKey: map.memberKey, digest: map.digest })
              ),
              button(`reject:${map.memberKey}`, t('rejectMap'), () =>
                act({ action: 'map.reject', memberKey: map.memberKey })
              )
            )
          : null
      )
    )
}

function ownerChoice(domain, { data, t, canManage, act }) {
  const current = domain.owner?.agent ?? ''
  if (!canManage) {
    return data.agents.find(({ id }) => id === current)?.label ?? (current || t('person'))
  }
  const agents =
    !current || data.agents.some(({ id }) => id === current)
      ? data.agents
      : [...data.agents, { id: current, label: current }]
  const select = el(
    'select',
    {
      'aria-label': t('ownerFor', { domain: domain.label }),
      'data-focus': `owner:${domain.id}`,
      onchange: () =>
        act({ action: 'domain.owner', domain: domain.id, agent: select.value || null })
    },
    el('option', { value: '' }, t('person')),
    agents.map(({ id, label }) => el('option', { value: id }, label))
  )
  select.value = current
  return select
}

export function domainSection(data, context) {
  const { t, canManage, button, act } = context
  const { domains } = data.settings
  return el(
    'section',
    { 'aria-label': t('domains') },
    el('h2', {}, t('domains')),
    el('p', { class: 'muted' }, domains.length === 0 ? t('noMap') : t('domainsNote')),
    domains.length === 0
      ? null
      : table(
          t('domains'),
          [t('domain'), t('files'), t('ownerAgent'), t('mode')],
          domains.map((domain) => [
            domain.label,
            list(domain.roots.map(identifier)),
            ownerChoice(domain, { ...context, data }),
            el(
              'div',
              { class: 'actions' },
              t(domain.enforced ? 'enforced' : 'advisory'),
              canManage
                ? button(
                    `enforce:${domain.id}`,
                    t(domain.enforced ? 'turnOff' : 'turnOn'),
                    () =>
                      act({
                        action: 'domain.enforce',
                        domain: domain.id,
                        enforced: !domain.enforced
                      }),
                    {
                      'aria-label': t(domain.enforced ? 'stopEnforcing' : 'enforce', {
                        domain: domain.label
                      })
                    }
                  )
                : null
            )
          ])
        ),
    ...data.maps
      .filter(({ state }) => state === 'adopted')
      .flatMap((map) => [mapFacts(map, context), behaviors(map, context)])
  )
}

export function consultationSection(data, { t, canManage, button, act }) {
  const on = data.settings.automaticConsultation
  const { reviewed, required } = data.report
  return el(
    'section',
    { 'aria-label': t('consultation') },
    el('h2', {}, t('consultation')),
    el('p', {}, t(on ? 'consultationOn' : 'consultationOff')),
    on ? null : el('p', { class: 'muted' }, t('reviewedSoFar', { reviewed, required })),
    canManage
      ? el(
          'div',
          { class: 'actions' },
          button('consultation', t(on ? 'consultationStop' : 'consultationStart'), () =>
            act({ action: 'consultation.set', automatic: !on })
          )
        )
      : null
  )
}

export function ruleSection(data, { t, canManage, button, act }) {
  const labels = new Map(data.settings.domains.map(({ id, label }) => [id, label]))
  const rules = data.rules.filter(({ state }) => state !== 'retired')
  return el(
    'section',
    { 'aria-label': t('rules') },
    el('h2', {}, t('rules')),
    el('p', { class: 'muted' }, t(rules.length === 0 ? 'noRules' : 'rulesNote')),
    rules.length === 0
      ? null
      : table(
          t('rules'),
          [t('rule'), t('domain'), t('covers'), t('state')],
          rules.map((rule) => [
            el('span', { class: 'prose' }, rule.text),
            labels.get(rule.domain) ?? rule.domain,
            list([...rule.paths, ...rule.mechanisms].map(identifier)),
            el(
              'div',
              { class: 'actions' },
              t(rule.stale ? 'ruleOutdated' : `rule.${rule.state}`),
              canManage && (rule.state === 'proposed' || rule.stale)
                ? button(`accept:${rule.id}`, t('acceptRule'), () =>
                    act({ action: 'rule.accept', ruleId: rule.id })
                  )
                : null,
              canManage
                ? button(`retire:${rule.id}`, t('retireRule'), () =>
                    act({ action: 'rule.retire', ruleId: rule.id })
                  )
                : null
            )
          ])
        )
  )
}
