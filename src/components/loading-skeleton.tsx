/** A single shimmer bar. Compose these (or the shapes below) for loading states. */
export function LoadingSkeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton ${className ?? ''}`} />
}

/** Loading state for a summary/KPI card. */
export function SkeletonCard() {
  return (
    <div aria-hidden="true" className="rounded-box border border-base-300 p-4">
      <div className="flex items-center gap-3">
        <LoadingSkeleton className="size-10 rounded-full" />
        <div className="flex-1 space-y-2">
          <LoadingSkeleton className="h-3 w-1/2" />
          <LoadingSkeleton className="h-3 w-1/3" />
        </div>
      </div>
      <LoadingSkeleton className="mt-4 h-6 w-24" />
    </div>
  )
}

/** Loading state for a list of rows (transactions, rules, goals…). */
export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="space-y-3">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3">
          <LoadingSkeleton className="size-9 rounded-full" />
          <div className="flex-1 space-y-2">
            <LoadingSkeleton className="h-3 w-1/2" />
            <LoadingSkeleton className="h-3 w-1/4" />
          </div>
          <LoadingSkeleton className="h-4 w-20" />
        </div>
      ))}
    </div>
  )
}

/** Loading state for a table (net worth accounts, exports…). */
export function SkeletonTable({
  rows = 4,
  columns = 4,
}: {
  rows?: number
  columns?: number
}) {
  const gridStyle = {
    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
  }
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden rounded-box border border-base-300"
    >
      <div
        className="grid gap-3 border-b border-base-300 bg-base-200/60 p-3"
        style={gridStyle}
      >
        {Array.from({ length: columns }, (_, index) => (
          <LoadingSkeleton key={index} className="h-3" />
        ))}
      </div>
      <div className="divide-y divide-base-300">
        {Array.from({ length: rows }, (_row, rowIndex) => (
          <div key={rowIndex} className="grid gap-3 p-3" style={gridStyle}>
            {Array.from({ length: columns }, (_cell, cellIndex) => (
              <LoadingSkeleton key={cellIndex} className="h-3" />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
