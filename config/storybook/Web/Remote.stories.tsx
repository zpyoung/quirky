import { useState, type ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, waitFor, within } from 'storybook/test'
import { HostCombobox, type HostComboboxOption } from '@/components/host-picker/HostCombobox'
import { SshTargetServerStatusLine } from '@/components/settings/SshTargetServerStatus'
import type { SshConnectionState, SshTarget } from '../../../src/shared/ssh-types'

const localHost: HostComboboxOption = { id: 'local', label: 'This computer', group: 'Local' }

const hosts: HostComboboxOption[] = [
  localHost,
  { id: 'studio', label: 'Studio Quirky', group: 'Remote servers', detail: 'Connected' },
  {
    id: 'build',
    label: 'Build lab',
    searchText: 'ci-builder.example.invalid',
    group: 'SSH hosts',
    detail: 'Disconnected'
  },
  {
    id: 'archive',
    label: 'Archive server',
    group: 'Remote servers',
    detail: 'Unavailable',
    disabled: true
  }
]

const sshTarget: SshTarget = {
  id: 'storybook-build',
  label: 'Build lab',
  host: 'ci-builder.example.invalid',
  port: 22,
  username: 'builder'
}

const linkedSshState: SshConnectionState = {
  targetId: sshTarget.id,
  status: 'connected',
  error: null,
  reconnectAttempt: 0
}

function ControlledPicker(props: ComponentProps<typeof HostCombobox>): React.JSX.Element {
  const [selected, setSelected] = useState(props.value)
  return (
    <HostCombobox
      {...props}
      value={selected}
      onChange={(id) => {
        setSelected(id)
        props.onChange(id)
      }}
    />
  )
}

const meta = {
  title: 'Web/Remote',
  component: HostCombobox,
  tags: ['autodocs'],
  args: {
    options: hosts,
    value: localHost.id,
    ariaLabel: 'Host',
    placeholder: 'Choose a host',
    onChange: fn()
  },
  decorators: [
    (Story) => (
      <div className="min-h-80 max-w-xl bg-background p-6 text-foreground">
        <Story />
      </div>
    )
  ],
  render: (args) => <ControlledPicker key={args.value} {...args} />
} satisfies Meta<typeof HostCombobox>

export default meta

type Story = StoryObj<typeof meta>

export const HostPicker: Story = {
  async play({ args, canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: 'Host' })
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.tab()
    await expect(trigger).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    const search = await page.findByPlaceholderText('Search hosts…')
    await expect(search).toHaveFocus()
    await expect(page.getByRole('option', { name: /Archive server Unavailable/i })).toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await userEvent.type(search, 'ci-builder')
    await waitFor(async () => {
      await expect(page.getByRole('option', { name: /Build lab Disconnected/i })).toBeVisible()
    })
    await expect(page.queryByRole('option', { name: /Studio Quirky/i })).not.toBeInTheDocument()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await expect(trigger).toHaveTextContent('Build lab')
    await expect(args.onChange).toHaveBeenCalledWith('build')
    await waitFor(async () => {
      await expect(page.queryByPlaceholderText('Search hosts…')).not.toBeInTheDocument()
    })
    await userEvent.click(trigger)
    await expect(await page.findByPlaceholderText('Search hosts…')).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await waitFor(async () => {
      await expect(page.queryByPlaceholderText('Search hosts…')).not.toBeInTheDocument()
    })
  }
}

export const NoHostsMatch: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('combobox', { name: 'Host' }))
    await userEvent.type(await page.findByPlaceholderText('Search hosts…'), 'missing-host')
    await waitFor(async () => {
      await expect(page.getByText('No hosts match.')).toBeVisible()
    })
    await expect(page.queryByRole('option')).not.toBeInTheDocument()
  }
}

export const NoHosts: Story = {
  args: { options: [], value: '' },
  async play({ canvas, canvasElement, userEvent }) {
    const trigger = canvas.getByRole('combobox', { name: 'Host' })
    await expect(trigger).toHaveTextContent('Choose a host')
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(trigger)
    await waitFor(async () => {
      await expect(page.getByText('No hosts match.')).toBeVisible()
    })
  }
}

export const PickerDisabled: Story = {
  args: { disabled: true },
  async play({ canvas }) {
    await expect(canvas.getByRole('combobox', { name: 'Host' })).toBeDisabled()
  }
}

export const BoundedHostList: Story = {
  args: {
    options: [
      localHost,
      ...Array.from({ length: 51 }, (_, index) => ({
        id: `runner-${index + 1}`,
        label: `Runner ${index + 1}`,
        group: 'SSH hosts'
      }))
    ]
  },
  async play({ canvas, canvasElement, userEvent }) {
    const page = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('combobox', { name: 'Host' }))
    await waitFor(async () => {
      await expect(page.getByText(/1 more host\. Search by name/i)).toBeVisible()
    })
    await expect(page.queryByRole('option', { name: 'Runner 51' })).not.toBeInTheDocument()
    await userEvent.type(page.getByPlaceholderText('Search hosts…'), 'Runner 51')
    await waitFor(async () => {
      await expect(page.getByRole('option', { name: 'Runner 51' })).toBeVisible()
    })
  }
}

export const SshTunnelUnsupported: Story = {
  render: () => (
    <SshTargetServerStatusLine
      target={{
        ...sshTarget,
        managedServerUnavailable: { reason: 'ssh_tunnel_unavailable', appVersion: '2026.12.29' }
      }}
      state={undefined}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(/doesn’t allow port forwarding/i)).toBeVisible()
  }
}

export const SshHomeNoexec: Story = {
  render: () => (
    <SshTargetServerStatusLine
      target={{
        ...sshTarget,
        managedServerUnavailable: { reason: 'runtime_noexec', appVersion: '2026.12.29' }
      }}
      state={undefined}
    />
  ),
  async play({ canvas }) {
    await expect(canvas.getByText(/home folder is mounted with noexec/i)).toBeVisible()
  }
}

export const SshServerNotAnswering: Story = {
  render: () => (
    <SshTargetServerStatusLine
      target={sshTarget}
      state={{
        ...linkedSshState,
        managedServer: {
          kind: 'managed',
          environmentId: 'storybook-build-server',
          serving: { state: 'unverifiable', detail: 'No reply from the server readiness probe.' }
        }
      }}
    />
  ),
  async play({ canvas }) {
    await expect(
      canvas.getByText(/couldn’t confirm that its server on Build lab is answering/i)
    ).toBeVisible()
  }
}

export const SshLaunchSessionEnded: Story = {
  render: () => (
    <SshTargetServerStatusLine
      target={{ ...sshTarget, label: 'Studio Mac' }}
      state={{
        ...linkedSshState,
        remotePlatform: 'darwin',
        managedServer: {
          kind: 'managed',
          environmentId: 'storybook-build-server',
          launchSessionEnded: true
        }
      }}
    />
  ),
  async play({ canvas }) {
    await expect(
      canvas.getByText(/terminals on this Mac may have lost local network access/i)
    ).toBeVisible()
  }
}
