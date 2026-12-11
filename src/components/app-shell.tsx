import {
  ArrowLeftRight,
  ChartLine,
  Ellipsis,
  LayoutDashboard,
  LogOut,
  Repeat,
  Settings,
  Target,
  Wallet,
} from 'lucide-react'
import { Link, useRouter } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

import { authClient } from '../features/auth/client/auth-client'
import { ThemeToggle } from './theme-toggle'

type NavDestination =
  | '/dashboard'
  | '/transactions'
  | '/recurring'
  | '/budgets'
  | '/goals'
  | '/net-worth'
  | '/settings'

interface NavItem {
  to: NavDestination
  label: string
  icon: LucideIcon
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/recurring', label: 'Recurring', icon: Repeat },
  { to: '/budgets', label: 'Budgets', icon: Wallet },
  { to: '/goals', label: 'Goals', icon: Target },
  { to: '/net-worth', label: 'Net worth', icon: ChartLine },
  { to: '/settings', label: 'Settings', icon: Settings },
]

/** The five mobile tab slots: four primary destinations plus "More".
 * The overflow destinations stay reachable through the sheet and the sidebar. */
const MOBILE_TABS: readonly NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/budgets', label: 'Budgets', icon: Wallet },
  { to: '/goals', label: 'Goals', icon: Target },
]

const MOBILE_OVERFLOW: readonly NavItem[] = [
  { to: '/recurring', label: 'Recurring', icon: Repeat },
  { to: '/net-worth', label: 'Net worth', icon: ChartLine },
  { to: '/settings', label: 'Settings', icon: Settings },
]

function Sidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-base-300 bg-base-200 md:sticky md:top-0 md:flex md:h-dvh">
      <div className="px-5 pb-2 pt-6">
        <Link
          to="/dashboard"
          className="text-lg font-semibold tracking-tight text-base-content"
        >
          Expense Tracker
        </Link>
      </div>
      <nav aria-label="Primary" className="flex-1 px-3 py-2">
        <ul className="menu w-full gap-1">
          {NAV_ITEMS.map((item) => (
            <li key={item.to}>
              <Link to={item.to} activeProps={{ className: 'menu-active' }}>
                <item.icon aria-hidden="true" className="size-4" />
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="border-t border-base-300 p-4">
        <div className="space-y-2">
          <UserMenu />
          <p className="text-xs font-medium text-base-content/60">Theme</p>
          <ThemeToggle />
        </div>
      </div>
    </aside>
  )
}

function MobileTopBar() {
  return (
    <header className="sticky top-0 z-30 border-b border-base-300 bg-base-100/90 px-4 py-3 backdrop-blur md:hidden">
      <span className="text-base font-semibold tracking-tight">
        Expense Tracker
      </span>
    </header>
  )
}

/** Name, email and sign-out (AC1.5). The signed-in layout only renders once
 * the session is known, so `undefined` here is just the root pending state —
 * show skeletons, never an empty "signed in as nobody". */
function UserMenu() {
  const router = useRouter()
  const { data: session, isPending } = authClient.useSession()
  const [signingOut, setSigningOut] = useState(false)

  const signOut = () => {
    void (async () => {
      setSigningOut(true)
      try {
        await authClient.signOut()
        await router.navigate({ to: '/login' })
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
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-sm font-medium text-primary-content">
          {initials}
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{session.user.name}</p>
          <p className="truncate text-xs text-base-content/60">
            {session.user.email}
          </p>
        </div>
      </div>
      <button
        type="button"
        className="btn btn-ghost btn-sm w-full justify-start"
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
  )
}

function MobileMoreSheet() {
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)

  // Native <dialog> gives us the focus trap, Escape-to-close and (as a safety net
  // re-implemented here) focus restoration to the trigger.
  const returnFocusToTrigger = () => triggerRef.current?.focus()

  return (
    <div className="flex flex-1 flex-col items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => dialogRef.current?.showModal()}
        className="flex w-full flex-col items-center gap-1 py-2 text-[0.6875rem] text-base-content/60"
      >
        <Ellipsis aria-hidden="true" className="size-5" />
        More
      </button>
      <dialog
        ref={dialogRef}
        className="modal modal-bottom md:hidden"
        onClose={returnFocusToTrigger}
      >
        <div className="modal-box">
          <p className="mb-2 text-sm font-medium text-base-content/70">More</p>
          <ul className="menu w-full gap-1">
            {MOBILE_OVERFLOW.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  activeProps={{ className: 'menu-active' }}
                  onClick={() => dialogRef.current?.close()}
                >
                  <item.icon aria-hidden="true" className="size-4" />
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-4 border-t border-base-300 pt-4">
            <UserMenu />
            <p className="mb-2 mt-4 text-sm font-medium text-base-content/70">
              Theme
            </p>
            <ThemeToggle />
          </div>
        </div>
        <form method="dialog" className="modal-backdrop">
          <button aria-label="Close menu">close</button>
        </form>
      </dialog>
    </div>
  )
}

function BottomTabBar() {
  return (
    <nav
      aria-label="Mobile"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-base-300 bg-base-100 pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid grid-cols-5">
        {MOBILE_TABS.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              inactiveProps={{ className: 'text-base-content/60' }}
              activeProps={{ className: 'text-primary' }}
            >
              {({ isActive }) => (
                <span className="flex flex-col items-center gap-1 py-2 text-[0.6875rem]">
                  <item.icon
                    aria-hidden="true"
                    className={`size-5 ${isActive ? 'text-primary' : ''}`}
                  />
                  {item.label}
                </span>
              )}
            </Link>
          </li>
        ))}
        <li>
          <MobileMoreSheet />
        </li>
      </ul>
    </nav>
  )
}

/** Application frame: sidebar navigation from `md` up, a top bar and bottom tab
 * bar below it. Pages render inside the content column. */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-base-100 text-base-content md:flex">
      <Sidebar />
      <div className="flex w-full min-w-0 flex-1 flex-col">
        <MobileTopBar />
        <main className="mx-auto w-full max-w-5xl flex-1 px-4 pb-28 pt-6 md:px-8 md:pb-12 md:pt-8">
          {children}
        </main>
      </div>
      <BottomTabBar />
    </div>
  )
}
