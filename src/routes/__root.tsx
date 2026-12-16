import { FileQuestionMark, RefreshCw, TriangleAlert } from 'lucide-react'
import {
  HeadContent,
  Link,
  Outlet,
  Scripts,
  createRootRoute,
  useRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { AppShell } from '../components/app-shell'
import { LoadingSkeleton, SkeletonList } from '../components/loading-skeleton'
import { PageHeader } from '../components/page-header'
import { THEME_NAMES, THEME_STORAGE_KEY } from '../hooks/use-theme'

import appCss from '../styles/app.css?url'

/**
 * Runs synchronously in <head>, before first paint: reads the persisted theme
 * preference (falling back to the OS setting) and sets `data-theme` on <html> to
 * the matching daisyUI theme name. This is what makes a hard reload with dark
 * selected flash-free. It mirrors `applyTheme()` in src/hooks/use-theme.ts — keep
 * the two in sync.
 */
const themeInitScript = `
(function () {
  var names = ${JSON.stringify(THEME_NAMES)};
  var stored = null;
  try { stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}); } catch (e) {}
  var preference = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
  var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  var resolved = preference === 'system' ? (prefersDark ? 'dark' : 'light') : preference;
  document.documentElement.setAttribute('data-theme', names[resolved]);
  document.documentElement.style.colorScheme = resolved;
})();
`

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'theme-color', content: '#573989' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-title', content: 'Expenses' },
      { title: 'Expense Tracker' },
      {
        name: 'description',
        content:
          'Track expenses, recurring bills, budgets, goals and net worth.',
      },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      {
        rel: 'icon',
        href: '/icon-192.png',
        type: 'image/png',
        sizes: '192x192',
      },
      {
        rel: 'apple-touch-icon',
        href: '/apple-touch-icon.png',
        sizes: '180x180',
      },
    ],
  }),
  component: RootComponent,
  errorComponent: RootError,
  notFoundComponent: RootNotFound,
  pendingComponent: RootPending,
  shellComponent: RootDocument,
})

/**
 * Server state lives in TanStack Query (Architecture §7). One client per
 * request on the server — useState runs the factory once per document render
 * — so cached data is never shared between visitors; on the client it is the
 * stable singleton for the session.
 */
function RootComponent() {
  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => {
        // A browser may block registration. The online app still works.
        console.warn('Offline launch screen unavailable.')
      })
    }
  }, [])

  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            refetchOnWindowFocus: false,
            staleTime: 30_000,
          },
        },
      }),
  )

  return (
    <QueryClientProvider client={queryClient}>
      <Outlet />
    </QueryClientProvider>
  )
}

/** Unexpected errors never show details or stack traces — just a way forward. */
function RootError() {
  const router = useRouter()
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div
        role="alert"
        className="alert alert-error max-w-md flex-col items-start sm:flex-row sm:items-center"
      >
        <TriangleAlert aria-hidden="true" className="size-5 shrink-0" />
        <div className="flex-1">
          <h1 className="font-semibold">Something went wrong</h1>
          <p className="text-sm">
            An unexpected error occurred. Try again — if it keeps happening,
            please come back later.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            void router.invalidate()
          }}
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          Try again
        </button>
      </div>
    </div>
  )
}

function RootNotFound() {
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      <div className="flex max-w-md flex-col items-center gap-3 text-center">
        <span className="grid size-12 place-items-center rounded-full bg-base-200 text-base-content/60">
          <FileQuestionMark aria-hidden="true" className="size-6" />
        </span>
        <h1 className="text-xl font-semibold">Page not found</h1>
        <p className="text-sm text-base-content/70">
          That page doesn't exist. It may have moved.
        </p>
        <Link to="/dashboard" className="btn btn-primary btn-sm mt-2">
          Go to the dashboard
        </Link>
      </div>
    </div>
  )
}

function RootPending() {
  return (
    <AppShell>
      <div aria-busy="true" aria-live="polite">
        <PageHeader title="Loading…" description="Fetching your data." />
        <div className="space-y-4">
          <LoadingSkeleton className="h-24 rounded-box" />
          <SkeletonList rows={5} />
        </div>
      </div>
    </AppShell>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
