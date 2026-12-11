CREATE TYPE "recurring_frequency" AS ENUM('weekly', 'monthly', 'quarterly', 'yearly');--> statement-breakpoint
CREATE TYPE "recurring_kind" AS ENUM('expense', 'income');--> statement-breakpoint
CREATE TYPE "recurring_status" AS ENUM('active', 'paused', 'cancelled');--> statement-breakpoint
CREATE TABLE "recurring_occurrences" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"due_date" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"transaction_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_occurrences_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "recurring_occurrences_amount_minor_positive_check" CHECK ("recurring_occurrences"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "recurring_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" "recurring_kind" NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"category_id" text NOT NULL,
	"frequency" "recurring_frequency" NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"generate_from_date" date NOT NULL,
	"status" "recurring_status" NOT NULL,
	"paused_on" date,
	"cancelled_on" date,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_rules_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "recurring_rules_amount_minor_positive_check" CHECK ("recurring_rules"."amount_minor" > 0),
	CONSTRAINT "recurring_rules_end_date_after_start_date_check" CHECK ("recurring_rules"."end_date" is null or "recurring_rules"."end_date" >= "recurring_rules"."start_date")
);
--> statement-breakpoint
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_rule_id_user_id_recurring_rules_id_user_id_fk" FOREIGN KEY ("rule_id","user_id") REFERENCES "recurring_rules"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_transaction_id_user_id_transactions_id_user_id_fk" FOREIGN KEY ("transaction_id","user_id") REFERENCES "transactions"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_category_id_user_id_categories_id_user_id_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "categories"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recurring_occurrences_rule_due_date_unique" ON "recurring_occurrences" USING btree ("rule_id","due_date");--> statement-breakpoint
CREATE INDEX "recurring_occurrences_user_due_date_idx" ON "recurring_occurrences" USING btree ("user_id","due_date");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_rule_id_user_id_recurring_rules_id_user_id_fk" FOREIGN KEY ("recurring_rule_id","user_id") REFERENCES "recurring_rules"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_recurring_occurrence_id_user_id_recurring_occurrences_id_user_id_fk" FOREIGN KEY ("recurring_occurrence_id","user_id") REFERENCES "recurring_occurrences"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_user_rule_idx" ON "transactions" USING btree ("user_id","recurring_rule_id");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_recurring_occurrence_id_unique" ON "transactions" USING btree ("recurring_occurrence_id");