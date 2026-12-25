const confirmedUses = ({ placements, associations }) => ({
  confirmedMemberships: placements.map(({ membershipId }) => membershipId),
  confirmedAssociations: associations.map(({ id }) => id)
})

const optional = (text) => text.trim() || null

export const PEOPLE_ONLY = 'Only people can use it now.'

/** How each change to a row is asked for. `target` is the record whose revision it checks. */
export const ROW_CHANGES = {
  rename: {
    command: 'resources.rename',
    target: ({ entry }) => entry,
    start: ({ entry }) => ({ label: entry.user.label ?? '' }),
    input: ({ values }) => ({ label: optional(values.label) }),
    done: 'Renamed.'
  },
  note: {
    command: 'resources.annotate',
    target: ({ entry }) => entry,
    start: ({ entry: { guidance } }) => ({
      description: guidance?.description ?? '',
      assumption: guidance?.assumption ?? '',
      sourceRevision: guidance?.sourceRevision ?? ''
    }),
    input: ({ values }) => ({
      description: optional(values.description),
      assumption: optional(values.assumption),
      sourceRevision: optional(values.sourceRevision)
    }),
    done: 'Shared note saved.'
  },
  place: {
    command: 'memberships.update',
    target: ({ membership }) => membership,
    start: ({ membership }) => ({
      purpose: membership.purpose,
      label: membership.label ?? '',
      note: membership.note ?? ''
    }),
    input: ({ values }) => ({
      purpose: values.purpose.trim(),
      label: optional(values.label),
      note: optional(values.note)
    }),
    done: 'Saved for this collection.'
  },
  remove: {
    command: 'resources.unlink',
    target: ({ entry }) => entry,
    input: (_open, row) => confirmedUses(row),
    done: 'Removed.'
  },
  relink: {
    command: 'resources.relink',
    target: ({ entry }) => entry,
    input: ({ replacement }, row) => ({ target: replacement.target, ...confirmedUses(row) }),
    done: 'Updated.'
  },
  /** Keeps it to people, which its exact copies don't survive. */
  withdraw: {
    command: 'resources.share',
    target: ({ entry }) => entry,
    input: () => ({ visibility: 'people' }),
    done: PEOPLE_ONLY
  },
  leave: {
    command: 'memberships.remove',
    target: ({ membership }) => membership,
    input: () => ({}),
    done: 'Removed from this collection.'
  },
  move: {
    command: 'memberships.move',
    target: ({ membership }) => membership,
    input: ({ after }) => ({ after }),
    done: 'Moved.'
  }
}

/** A form holds text the user typed. The other changes only ask a question. */
export const isForm = (kind) => Boolean(ROW_CHANGES[kind].start)

export const isEdited = (open, row) => {
  const start = ROW_CHANGES[open.kind].start?.(row) ?? {}
  return Object.entries(start).some(([key, text]) => open.values[key] !== text)
}
