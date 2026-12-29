import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn } from 'storybook/test'
import { Button } from '@/components/ui/button'

const meta = {
  title: 'Primitives/Button',
  component: Button,
  tags: ['autodocs'],
  decorators: [
    (Story, { globals }) => (
      <div className={globals.theme === 'light' ? '' : 'dark'}>
        <div className="bg-background p-6 text-foreground">
          <Story />
        </div>
      </div>
    )
  ],
  args: {
    children: 'Save changes',
    type: 'button',
    variant: 'default',
    size: 'default',
    disabled: false,
    onClick: fn()
  },
  argTypes: {
    children: {
      control: 'text',
      description: 'Visible label and accessible name for this example.'
    },
    variant: {
      control: 'select',
      options: [
        'default',
        'secondary',
        'outline',
        'ghost',
        'link',
        'warning',
        'destructive',
        'muted-field-icon',
        'destructive-chip'
      ],
      description: 'Visual emphasis. Use destructive only for irreversible actions.'
    },
    size: {
      control: 'select',
      options: ['default', 'xs', 'sm', 'lg'],
      description: 'Text button size. Icon-only sizes require a separate accessible name.'
    },
    type: {
      control: 'select',
      options: ['button', 'submit', 'reset'],
      description: 'Native form behavior.'
    },
    disabled: {
      control: 'boolean',
      description: 'Prevents activation and removes the button from tab order.'
    },
    onClick: { control: false, description: 'Runs on activation by pointer or keyboard.' }
  }
} satisfies Meta<typeof Button>

export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

export const Keyboard: Story = {
  async play({ args, canvas, userEvent }) {
    const button = canvas.getByRole('button', { name: 'Save changes' })
    await userEvent.tab()
    await expect(button).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(args.onClick).toHaveBeenCalledTimes(1)
    await userEvent.keyboard(' ')
    await expect(args.onClick).toHaveBeenCalledTimes(2)
  }
}

export const Disabled: Story = {
  args: { disabled: true },
  async play({ args, canvas, userEvent }) {
    const button = canvas.getByRole('button', { name: 'Save changes' })
    await expect(button).toBeDisabled()
    await userEvent.tab()
    await expect(button).not.toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(args.onClick).not.toHaveBeenCalled()
  }
}

export const Hover: Story = { parameters: { pseudo: { hover: true } } }

export const FocusVisible: Story = { parameters: { pseudo: { focusVisible: true } } }
