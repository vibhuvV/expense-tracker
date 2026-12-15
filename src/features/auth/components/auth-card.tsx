import { useEffect, useState, type ReactNode } from 'react'

import { BrandPanel } from './brand'

export function AuthCard({ children }: { children: ReactNode }) {
  // A native form submission before hydration would just reload this page.
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])

  return (
    <div className="flex min-h-dvh flex-col bg-base-100 text-base-content lg:flex-row lg:p-5">
      <BrandPanel />
      <main
        inert={!ready}
        aria-busy={!ready}
        className="flex flex-1 items-center justify-center px-5 py-10 sm:px-10"
      >
        <div className="auth-rise w-full max-w-[24rem] space-y-6">
          {children}
        </div>
      </main>
    </div>
  )
}

/**
 * The page's single h1, optionally preceded by a small uppercase eyebrow
 * ("Welcome back") that sets the tone without changing the accessible name.
 */
export function AuthTitle({
  children,
  eyebrow,
}: {
  children: ReactNode
  eyebrow?: string
}) {
  return (
    <div className="space-y-1.5">
      {eyebrow && (
        <p className="text-[11px] font-semibold tracking-[0.2em] text-primary uppercase">
          {eyebrow}
        </p>
      )}
      <h1 className="font-display text-4xl tracking-tight sm:text-5xl">
        {children}
      </h1>
    </div>
  )
}
