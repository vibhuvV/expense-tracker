ALTER TABLE "categories" ADD COLUMN "is_investment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_investment_expense_check" CHECK (not "categories"."is_investment" or "categories"."kind" = 'expense');
--> statement-breakpoint
UPDATE "categories"
SET "is_investment" = true
WHERE "is_seed" AND "kind" = 'expense' AND lower("name") = 'investments/sip';
