export function fillText(template, values) {
  return template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match)
}

function sourceText(t, command) {
  if (command.source === 'definition') {
    return t.testCommandFromPipeline
  }
  return command.source === 'override'
    ? t.testCommandFromProject
    : fillText(t.testCommandFromFiles, { files: command.evidence || '' })
}

export function commandPlace(t, cwd) {
  return cwd ? fillText(t.commandInFolder, { folder: cwd }) : t.commandInRoot
}

function overrideForm({ el, t, busy, drafts, onSave }, member) {
  const { command } = member
  const chosen = command.status === 'resolved' ? command : null
  const draft = drafts.get(member.repoKey)
  const commandInput = el('input', {
    type: 'text',
    maxlength: 4096,
    placeholder: command.candidates?.[0] || 'pnpm test',
    disabled: busy || undefined
  })
  commandInput.value = draft?.command ?? (chosen?.command || '')
  const folderInput = el('input', {
    type: 'text',
    maxlength: 512,
    placeholder: 'packages/web',
    disabled: busy || undefined
  })
  folderInput.value = draft?.cwd ?? (chosen?.cwd || '')
  // The panel rebuilds itself on every change, so typed text has to outlive these inputs.
  const keepDraft = () =>
    drafts.set(member.repoKey, { command: commandInput.value, cwd: folderInput.value })
  commandInput.addEventListener('input', keepDraft)
  folderInput.addEventListener('input', keepDraft)
  const save = (payload) => void onSave({ repoKey: member.repoKey, ...payload })
  return el('details', { open: chosen && !draft ? undefined : '' }, [
    el('summary', { text: chosen ? t.testCommandChange : t.testCommandSet }),
    el('label', { text: t.testCommandLabel }, [commandInput]),
    el('label', { text: t.testCommandFolderLabel }, [folderInput]),
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        text: t.testCommandSave,
        disabled: busy || undefined,
        onClick: () => {
          if (commandInput.value.trim()) {
            save({ command: commandInput.value, cwd: folderInput.value })
          }
        }
      }),
      chosen?.source === 'override'
        ? el('button', {
            type: 'button',
            text: t.testCommandUseDetected,
            disabled: busy || undefined,
            onClick: () => save({ command: '' })
          })
        : null
    ])
  ])
}

function memberRow(view, check, member) {
  const { el, t } = view
  const { command } = member
  const name = `${check.stageName} · ${member.label}`
  // A command written in the pipeline always wins, so a project setting would do nothing.
  const editable = member.repoKey && command.source !== 'definition'
  return el('div', { className: 'test-command' }, [
    el('span', { text: name }),
    ...(command.status === 'resolved'
      ? [
          el('code', { text: command.command }),
          el('span', { text: `${commandPlace(t, command.cwd)} · ${sourceText(t, command)}` })
        ]
      : [el('span', { className: 'test-command-problem', text: command.reason })]),
    editable ? overrideForm(view, member) : null
  ])
}

/** Each project's test command and folder, shown before a run starts. */
export function renderTestCommands(view) {
  const { el, t, preview } = view
  if (!preview || (preview.status === 'ready' && preview.checks.length === 0)) {
    return null
  }
  const body =
    preview.status === 'loading'
      ? [el('p', { text: t.testCommandsLoading })]
      : preview.status === 'failed'
        ? [el('p', { text: t.testCommandsFailed })]
        : preview.checks.flatMap((check) =>
            check.members.map((member) => memberRow(view, check, member))
          )
  return el('section', { className: 'test-commands', 'aria-label': t.testCommands }, [
    el('strong', { text: t.testCommands }),
    ...body,
    preview.saveFailed ? el('p', { role: 'alert', text: t.testCommandSaveFailed }) : null
  ])
}
