CREATE TYPE "goal_status" AS ENUM('active', 'achieved', 'archived');--> statement-breakpoint
CREATE TABLE "budgets" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category_id" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"effective_from" date NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budgets_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "budgets_amount_minor_positive_check" CHECK ("budgets"."amount_minor" > 0),
	CONSTRAINT "budgets_effective_from_month_start_check" CHECK ("budgets"."effective_from" = date_trunc('month', "budgets"."effective_from"::timestamp)::date)
);
--> statement-breakpoint
CREATE TABLE "goal_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"goal_id" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"date" date NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goal_entries_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "goal_entries_amount_minor_nonzero_check" CHECK ("goal_entries"."amount_minor" <> 0),
	CONSTRAINT "goal_entries_note_length_check" CHECK (char_length("goal_entries"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "savings_goals" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"target_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"target_date" date,
	"status" "goal_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_goals_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "savings_goals_target_minor_positive_check" CHECK ("savings_goals"."target_minor" > 0),
	CONSTRAINT "savings_goals_name_length_check" CHECK (char_length("savings_goals"."name") <= 40)
);
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_user_id_categories_id_user_id_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "categories"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_entries" ADD CONSTRAINT "goal_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goal_entries" ADD CONSTRAINT "goal_entries_goal_id_user_id_savings_goals_id_user_id_fk" FOREIGN KEY ("goal_id","user_id") REFERENCES "savings_goals"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_goals" ADD CONSTRAINT "savings_goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_user_category_effective_from_unique" ON "budgets" USING btree ("user_id","category_id","effective_from");--> statement-breakpoint
CREATE INDEX "goal_entries_user_goal_idx" ON "goal_entries" USING btree ("user_id","goal_id");