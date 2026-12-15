import { createFileRoute } from '@tanstack/react-router'

import { SimulatorPage } from '../../features/simulator/components/simulator-page'

/**
 * The what-if simulator (AC15.1–AC15.3). Purely client-side: the feature has
 * no server folder and no query cache — nothing is ever saved — so there is
 * nothing to load. The _authed layout owns the session guard.
 */
export const Route = createFileRoute('/_authed/simulator')({
  component: SimulatorRoute,
})

function SimulatorRoute() {
  return <SimulatorPage />
}
