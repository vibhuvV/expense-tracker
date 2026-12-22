-- Schema-relative (ADR-0013, backlog #41): the generated "public". qualifier
-- on the type is stripped so the file applies to every test schema too.
CREATE TYPE "budget_period_kind" AS ENUM('monthly', 'rollover', 'annual');--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "period_kind" "budget_period_kind" DEFAULT 'monthly' NOT NULL;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "opening_carry_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "budgets" ADD COLUMN "carry_cap_minor" bigint;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_opening_carry_minor_nonnegative_check" CHECK ("budgets"."opening_carry_minor" >= 0);--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_carry_cap_minor_positive_check" CHECK ("budgets"."carry_cap_minor" is null or "budgets"."carry_cap_minor" > 0);--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_carry_only_on_rollover_check" CHECK (("budgets"."period_kind" = 'rollover') or ("budgets"."opening_carry_minor" = 0 and "budgets"."carry_cap_minor" is null));