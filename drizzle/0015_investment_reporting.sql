ALTER TABLE "users" ADD COLUMN "investment_reporting" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "investment_reviewed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "is_investment" boolean DEFAULT false NOT NULL;