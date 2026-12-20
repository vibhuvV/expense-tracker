/**
 * Drizzle schema barrel. One file per feature area (Architecture §4);
 * the server attaches this object once (src/db/client.ts) and Better Auth's
 * Drizzle adapter resolves its tables from it by export key.
 */
export * from './auth'
export * from './budgets'
export * from './categories'
export * from './goals'
export * from './mcp'
export * from './net-worth'
export * from './payment-cards'
export * from './recurring'
export * from './revisions'
export * from './transactions'
