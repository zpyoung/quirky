import { button, empty, group, heading, issueRow, t, title } from './controls.js'

// Every preview uses an independent project-bound request. A group is a view,
// never a project key that can be supplied to a write.
export async function groupInbox(selection, projects, read, open, perform) {
  const members = projects.filter(({ key }) => selection.members.includes(key))
  const list = group('stack')
  const more = button(t('More projects'), () => perform(append))
  let offset = 0
  async function append() {
    const batch = members.slice(offset, offset + 4)
    const sections = await Promise.all(
      batch.map(async (member) => {
        const { items } = await read(member.key)
        return group(
          'stack',
          group(
            'bar',
            heading(member.name),
            button(t('Project issues'), () => open(member.key))
          ),
          items.length
            ? group(
                'list',
                items.slice(0, 5).map((item) => issueRow(item, (id) => open(member.key, id)))
              )
            : empty(t('No issues here. Change filters or file a new issue.'))
        )
      })
    )
    list.append(...sections)
    offset += batch.length
    more.hidden = offset >= members.length
  }
  await append()
  return [title(selection.name), list, more]
}
