export const nameOf = (entry) => entry.user.label ?? entry.source.name

/** A collection can call a resource something else without renaming it. */
export const titleOf = ({ entry, membership }) => membership?.label ?? nameOf(entry)
