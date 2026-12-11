import { ChevronDown, LogOut, Settings } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'

import { authClient } from '../features/auth/client/auth-client'
import { usePopover } from '../hooks/use-popover'

/**
 * The signed-in user's avatar card (initials, name, email) with a popover
 * offering Account (settings) and Sign out. Works in the desktop sidebar
 * footer and inside the mobile "More" sheet alike.
 */
export function UserMenu() {
  const { data: session, isPending } = authClient.useSession()
  const navigate = useNavigate()
  const { open, toggle, close, ref } = usePopover()
  const [signingOut, setSigningOut] = useState(false)

  const signOut = () => {
    void (async () => {
      setSigningOut(true)
      try {
        await authClient.signOut()
        await navigate({ to: '/login' })
      } finally {
        setSigningOut(false)
      }
    })()
  }

  if (isPending || !session) {
    return (
      <div className="space-y-2" aria-hidden="true">
        <div className="skeleton h-9 w-full" />
        <div className="skeleton h-8 w-24" />
      </div>
    )
  }

  const initials =
    session.user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]!.toUpperCase())
      .join('') || 'U'

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className="flex w-full items-center gap-3 rounded-field p-1 text-left hover:bg-base-200"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        onClick={toggle}
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-sm font-medium text-primary-content">
          {initials}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {session.user.name}
          </span>
          <span className="block truncate text-xs text-base-content/60">
            {session.user.email}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 text-base-content/60 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div
          role="menu"
          aria-label="Account"
          className="absolute bottom-full right-0 z-40 mb-1 w-56 rounded-box border border-base-300 bg-base-100 p-1 shadow-lg"
        >
          <div className="border-b border-base-300 px-3 py-2">
            <p className="truncate text-sm font-medium">{session.user.name}</p>
            <p className="truncate text-xs text-base-content/60">
              {session.user.email}
            </p>
          </div>
          <Link
            to="/settings"
            role="menuitem"
            className="mt-1 flex w-full items-center gap-2 rounded-field px-3 py-2 text-sm hover:bg-base-200"
            onClick={close}
          >
            <Settings aria-hidden="true" className="size-4" />
            Account
          </Link>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-field px-3 py-2 text-left text-sm text-error hover:bg-base-200"
            onClick={signOut}
            disabled={signingOut}
          >
            {signingOut ? (
              <span className="loading loading-spinner" aria-hidden="true" />
            ) : (
              <LogOut aria-hidden="true" className="size-4" />
            )}
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}
