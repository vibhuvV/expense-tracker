import {
  ArrowLeftRight,
  CalendarDays,
  ChartLine,
  Ellipsis,
  FlaskConical,
  LayoutDashboard,
  Repeat,
  Settings,
  Target,
  Wallet,
} from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useRef } from 'react'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

import { ThemeMenu } from './theme-menu'
import { UserMenu } from './user-menu'
import { Modal } from './modal'

type NavDestination =
  | '/dashboard'
  | '/transactions'
  | '/recurring'
  | '/calendar'
  | '/budgets'
  | '/goals'
  | '/net-worth'
  | '/simulator'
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
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/budgets', label: 'Budgets', icon: Wallet },
  { to: '/goals', label: 'Goals', icon: Target },
  { to: '/net-worth', label: 'Net worth', icon: ChartLine },
  { to: '/simulator', label: 'Simulator', icon: FlaskConical },
  { to: '/settings', label: 'Settings', icon: Settings },
]

/** The five mobile tab slots: four primary destinations plus "More".
 * The overflow destinations stay reachable through the sheet and the sidebar. */
const MOBILE_TABS: readonly NavItem[] = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/recurring', label: 'Recurring', icon: Repeat },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
]

const MOBILE_OVERFLOW: readonly NavItem[] = [
  { to: '/budgets', label: 'Budgets', icon: Wallet },
  { to: '/goals', label: 'Goals', icon: Target },
  { to: '/net-worth', label: 'Net worth', icon: ChartLine },
  { to: '/simulator', label: 'Simulator', icon: FlaskConical },
  { to: '/settings', label: 'Settings', icon: Settings },
]

function Sidebar() {
  return (
    <aside className="hidden w-60 shrink-0 flex-col border-r border-base-300 bg-base-200 md:sticky md:top-0 md:flex md:h-dvh">
      <div className="flex items-center justify-between gap-2 px-5 pb-2 pt-5">
        <Link
          to="/dashboard"
          className="text-lg font-semibold tracking-tight text-base-content"
        >
          Expense Tracker
        </Link>
        <ThemeMenu />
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
        <UserMenu />
      </div>
    </aside>
  )
}

function MobileTopBar() {
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-base-300 bg-base-100/90 px-4 py-2.5 backdrop-blur md:hidden">
      <span className="text-base font-semibold tracking-tight">
        Expense Tracker
      </span>
      <ThemeMenu />
    </header>
  )
}

/** Name, email and sign-out (AC1.5). The signed-in layout only renders once
 * the session is known, so `undefined` here is just the root pending state —
 * show skeletons, never an empty "signed in as nobody". */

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
      <Modal
        dialogRef={dialogRef}
        title="More"
        className="modal-bottom md:hidden"
        onClose={returnFocusToTrigger}
      >
        <nav aria-label="More destinations">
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
        </nav>
        <div className="mt-4 border-t border-base-300 pt-4">
          <UserMenu />
        </div>
      </Modal>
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
