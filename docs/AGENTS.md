# Sub-agent roster and handoff rules

How work is divided in this project. The agent definitions live in `.opencode/agents/*.md` (OpenCode's native
location). Each agent has one responsibility, the minimum permissions it needs, a focused system prompt, and a
defined input and output contract. The orchestrator is the main agent you are talking to.

Two files carry this name. The root `AGENTS.md` is the project guide (commands, conventions, security, money and
date rules) that every agent loads. This file is only the roster and its handoff rules; references are always path-qualified.

## Roster

| Agent | Id | One responsibility | May edit | May run |
| --- | --- | --- | --- | --- |
| Orchestrator | (main agent) | Plans briefs, sequences work, integrates, runs all checks, commits, talks to the owner | anything, for integration fixes | everything |
| Architect | `architect` | Owns the data model, module boundaries and ADRs; reviews structural changes | `docs/**` only | read-only commands |
| Backend engineer | `backend-engineer` | Schema and migrations, repositories, services, server functions, recurring engine, database and CI tooling | `src/features/**` (except `components/` and `client/`), `src/db/**`, `src/server/**`, `src/lib/**`, `src/routes/api/**`, `drizzle/**`, `scripts/**`, `tests/unit/**`, `tests/server/**`, `tests/helpers/**`, tooling config | pnpm, docker compose, git (never commits) |
| Frontend engineer | `frontend-engineer` | Routes, components, forms, charts, styling, accessibility, component and end-to-end tests | `src/routes/**` (except `api/`), `src/features/*/components/**`, `src/features/*/client/**`, `src/components/**`, `src/hooks/**`, `src/styles/**`, `tests/client/**`, `tests/e2e/**` | pnpm, git (never commits) |
| Test engineer | `test-engineer` | Test strategy; writes tests for finished slices; hunts edge cases; reports bugs instead of fixing app code | `tests/**` only | pnpm test, docker compose |
| Security reviewer | `security-reviewer` | Read-only audit of authentication, authorization, validation, headers, secrets and logging | nothing | read-only commands, `pnpm test`, `pnpm audit`, curl |
| Code reviewer | `code-reviewer` | Read-only review of each diff against the conventions and the plan | nothing | read-only commands, `pnpm typecheck`, `pnpm lint`, `pnpm test` |
| Docs keeper | `docs-keeper` | Keeps README, the root `AGENTS.md`, the ADRs and this file in sync with the code | `README.md`, `AGENTS.md` (root), `docs/**` | read-only commands |

## Why this roster

- **Architect** keeps data-model decisions in one head. It is read-only on application code so reviews stay independent of the author.
- **Backend and frontend engineers** split along the layering boundary (`server/` versus `components/`), which is also the file boundary, so they can work at the same time without conflicts.
- **Test engineer** is separate from the builders so that someone whose only goal is to break the code reviews every slice. It may not change application code: bugs go back to the builder.
- **Security reviewer and code reviewer are read-only** (edits denied, shell limited to inspection commands). A reviewer that cannot edit cannot "fix" its way past a finding.
- **Docs keeper** is cheap insurance that the root `AGENTS.md` — the context every agent reads — stays true.

## Input contract — the task brief

No agent starts without a brief from the orchestrator. A brief contains:

1. Phase and task ids from `docs/IMPLEMENTATION_PLAN.md`, and the goal in one sentence.
2. The files the agent may touch (from the table above).
3. Contract artifacts to build against: paths to the relevant `schema.ts`, `functions.ts` signatures and ADRs.
4. Acceptance criteria and required tests for the task.
5. Commands to run, and the definition of done.
6. The stop-and-ask list (below).

## Output contract — the summary

Every agent ends with a final message of at most 25 lines, in this shape, and never pastes file contents:

```text
Changed:      <path — what it does> (one line per file)
Decisions:    <anything chosen that the brief did not specify, and why>
Evidence:     <commands run and their pass/fail summary>
Open issues:  <risks, bugs found, things needed outside my file set>
```

Reviewers use a findings format instead: **Verdict** (approved / approved with changes / needs rework),
**Findings** ordered by severity, each with `path:line`, the problem and the concrete fix. "No findings" is
stated explicitly; it is never implied by silence.

## Handoff rules

1. **Contract first.** The Zod contracts in a feature's `schema.ts` are agreed before the UI is built. The UI is
   built against those types and wired to the server functions when they exist.
2. **Dependencies before parallel work.** A task listed as "⏩ X" in the plan may run concurrently with task X;
   anything else runs in the listed order.
3. **One file, one owner.** File sets in the roster are exclusive. If an agent needs a change outside its set,
   it stops and reports; it does not edit.
4. **Builders never commit.** The orchestrator is the only agent that stages, commits and merges, after checks pass.
5. **Verify before claiming.** A summary without command evidence is treated as unfinished work.
6. **Fix loop.** Reviewer findings go back to the original owner (or the orchestrator for small fixes); the
   reviewer re-checks only the changed diff.
7. **Nothing is dropped silently.** An agent that decides not to do part of a brief says so under "Open issues".

## Review gates

- **Code review** runs on every phase diff before merge. A phase is not done while any "must fix" finding is open.
- **Security review** runs on Phase 1 (auth and authorization), Phase 4 (cron route and materialiser) and Phase 9
  (full checklist). A phase is not done with a high finding open.
- **Architecture review** is requested by the orchestrator whenever a task touches the schema or module boundaries.

## Parallel work and shared resources

- Agents share one working tree by default, with disjoint file sets. A git worktree is used only when two agents
  genuinely must change the same files — which the roster is designed to prevent.
- **Databases.** Each test process gets its own schema, so agents can run tests concurrently. End-to-end tests use
  their own database and port (3100) so they do not collide with a development server on port 3000.
- **Dev server and end-to-end runs** are started by one agent at a time (normally the orchestrator).
- **Mail outbox file** is written only in test and end-to-end runs.

## Escalation

An agent escalates to the orchestrator when a task needs a file outside its set, a new dependency, a schema or
architecture change, or a destructive migration. The orchestrator then **stops and asks the owner before**:
changing the approved architecture or stack · adding a new major dependency · any destructive data or migration
decision · any deviation from the plan that costs more than about 30 minutes to reverse.

## Using the roster from OpenCode

Sub-agents run in child sessions with fresh context and report back when they go idle. The orchestrator gives
each one a complete brief, keeps working on tasks that do not overlap, and never polls. The permission globs in
`.opencode/agents/*.md` follow the OpenCode agents documentation and are verified once in Phase 0 (task 0.11).
