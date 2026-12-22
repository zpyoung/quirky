import React from 'react'

export function ShellIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  // Why black/white: shell sessions stay visually neutral beside the colored agent logos.
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <rect x="1.5" y="3" width="21" height="18" rx="2.5" fill="#000000" />
      <path
        d="M6 7.5 L11.5 12 L6 16.5"
        stroke="#ffffff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <path
        d="M12.5 16.5 L18 16.5"
        stroke="#ffffff"
        strokeWidth="2.6"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}
