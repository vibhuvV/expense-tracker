//  @ts-check

import path from 'node:path'

import { tanstackConfig } from '@tanstack/eslint-config'
import tseslint from 'typescript-eslint'

/**
 * Import-boundary rule (Architecture §3), implemented inline so it needs no
 * extra dependency. `no-restricted-imports` patterns match import SPECIFIERS,
 * which cannot express "this relative import resolves into src/db" — so this
 * rule resolves each specifier against the importing file (relative paths and
 * the `#/` and `@/` aliases) and matches the RESOLVED project path.
 */
const UI_FILE =
  /^(src\/routes\/(?!api(\/|$))|src\/(?:components|hooks)\/|src\/features\/[^/]+\/(?:components|client)\/)/u
const REPO_FILE = /^src\/features\/[^/]+\/server\/repo\.ts$/u

/**
 * Boundary table: a file matching `file` must not import anything whose
 * resolved path matches `forbidden`, unless it matches `allowed`.
 */
const BOUNDARIES = [
  {
    file: UI_FILE,
    forbidden: /^src\/(db|server)\//u,
    why: 'UI must not import src/db or src/server infrastructure',
  },
  {
    file: UI_FILE,
    forbidden: /^src\/start(\.[cm]?[jt]sx?)?$/u,
    why: 'UI must not import the global middleware module',
  },
  {
    file: UI_FILE,
    forbidden: /^src\/lib\/env(\.[cm]?[jt]sx?)?$/u,
    why: 'src/lib/env is server-only (it reads process.env)',
  },
  {
    file: UI_FILE,
    forbidden: /^src\/features\/[^/]+\/server\//u,
    allowed:
      /^src\/features\/[^/]+\/server\/functions(?:-[a-z0-9-]+)?(\.[cm]?[jt]sx?)?$/u,
    why: 'UI may import a feature server module only via its functions.ts (or a feature-scoped functions-*.ts split)',
  },
  {
    // Repos import only src/db/schema, src/db/owned.ts and drizzle-orm;
    // cross-feature reads go through services (Architecture §3).
    file: REPO_FILE,
    forbidden: /^src\/features\//u,
    why: 'Repositories must not import feature server modules (not even their own service)',
  },
]

/** Resolves a specifier to a project-relative path, or null for packages. */
function resolveSpecifier(fromFile, specifier) {
  if (specifier.startsWith('#/') || specifier.startsWith('@/')) {
    return path.posix.normalize(`src/${specifier.slice(2)}`)
  }
  if (specifier.startsWith('.')) {
    const dir = path.posix.dirname(fromFile)
    return path.posix.normalize(path.posix.join(dir, specifier))
  }
  return null
}

const boundariesPlugin = {
  meta: { name: 'boundaries' },
  rules: {
    'import-boundaries': {
      meta: {
        type: 'problem',
        docs: {
          description: 'Enforce the import boundaries of Architecture §3',
        },
        schema: [],
        messages: { boundary: 'Boundary violation: {{why}}.' },
      },
      create(context) {
        const filename = path
          .relative(process.cwd(), context.filename)
          .replaceAll('\\', '/')
        const check = (node, specifier) => {
          const resolved = resolveSpecifier(filename, specifier)
          if (resolved === null) return
          for (const boundary of BOUNDARIES) {
            if (!boundary.file.test(filename)) continue
            if (!boundary.forbidden.test(resolved)) continue
            if (boundary.allowed?.test(resolved)) continue
            context.report({
              node,
              messageId: 'boundary',
              data: { why: `${boundary.why} (imported "${specifier}")` },
            })
            return
          }
        }
        return {
          ImportDeclaration: (node) => check(node, node.source.value),
          ExportNamedDeclaration: (node) => {
            if (node.source) check(node, node.source.value)
          },
          ExportAllDeclaration: (node) => check(node, node.source.value),
        }
      },
    },
  },
}

export default [
  ...tanstackConfig,
  { plugins: { boundaries: boundariesPlugin } },
  // This worker is served verbatim, outside the TypeScript build.
  { ...tseslint.configs.disableTypeChecked, files: ['public/sw.js'] },

  // Project conventions (carried over from the scaffold config): the codebase
  // uses `T[]` array syntax, imports are not auto-sorted (Prettier has no
  // sorting plugin), and inline `import type` specifiers are the house style.
  {
    rules: {
      'import/no-cycle': 'off',
      'import/order': 'off',
      'sort-imports': 'off',
      'import/consistent-type-specifier-style': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/require-await': 'off',
      'pnpm/json-enforce-catalog': 'off',
    },
  },

  // Enforced import boundaries (Architecture §3) — see the inline plugin.
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'boundaries/import-boundaries': 'error',
    },
  },

  {
    // `createServerFn` may be called only in the literal chains of
    // features/*/server/functions.ts and in src/server/** (which owns the
    // shared sessionMiddleware) — Architecture §7 / ADR-0004. The Start
    // compiler transforms only literal chains, so no factory may wrap them.
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/server/**',
      'src/features/*/server/functions.ts',
      'src/features/*/server/functions-*.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@tanstack/react-start',
                '@tanstack/react-start/**',
                '@tanstack/start-client-core',
              ],
              importNames: ['createServerFn'],
              message:
                'Write server functions as literal createServerFn chains in features/*/server/functions.ts (Architecture §7).',
            },
          ],
        },
      ],
    },
  },

  {
    // The ADR-0013 connection-substitution seam requires `vi.mock(...)` to be
    // the FIRST statement of every server test file that binds the app's
    // repositories to the per-process schema (vitest hoists the mock above
    // the imports; the mocked module must never load). `import/first`
    // conflicts with that ordering by design.
    files: ['tests/server/**/*.{ts,tsx}'],
    rules: {
      'import/first': 'off',
    },
  },

  {
    // Services are framework-free (ADR-0013): no React, no TanStack Start.
    // Pattern-restricted now; the rule activates as features appear.
    files: ['src/features/*/server/service.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'react',
                'react-dom',
                'react-dom/*',
                '@tanstack/*',
                '@tanstack/**',
              ],
              message:
                'Services must stay framework-free (ADR-0013): no React, no TanStack Start, no HTTP.',
            },
          ],
        },
      ],
    },
  },

  // Prettier owns formatting; the @tanstack config ships no rules that fight
  // it (its only stylistic rule, spaced-comment, is Prettier-neutral), so no
  // eslint-config-prettier dependency is needed.

  {
    ignores: [
      // Root JS configs are not part of the tsconfig project (typed linting
      // would fail on them); they are checked by `pnpm format` instead.
      'eslint.config.js',
      'prettier.config.js',
      '.output/**',
      '.vercel/**',
      '.tanstack/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      'src/routeTree.gen.ts',
      'drizzle/**',
      'node_modules/**',
    ],
  },
]
