CREATE TYPE "account_kind" AS ENUM('bank', 'cash', 'investments', 'property', 'loan', 'card', 'other');--> statement-breakpoint
CREATE TYPE "account_type" AS ENUM('asset', 'liability');--> statement-breakpoint
CREATE TABLE "net_worth_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"type" "account_type" NOT NULL,
	"kind" "account_kind" NOT NULL,
	"currency" char(3) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "net_worth_accounts_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "net_worth_accounts_name_length_check" CHECK (char_length("net_worth_accounts"."name") <= 40),
	CONSTRAINT "net_worth_accounts_notes_length_check" CHECK ("net_worth_accounts"."notes" is null or char_length("net_worth_accounts"."notes") <= 500)
);
--> statement-breakpoint
CREATE TABLE "net_worth_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"as_of_date" date NOT NULL,
	"balance_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "net_worth_snapshots_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "net_worth_snapshots_balance_minor_range_check" CHECK ("net_worth_snapshots"."balance_minor" between -9000000000000000 and 9000000000000000)
);
--> statement-breakpoint
ALTER TABLE "net_worth_accounts" ADD CONSTRAINT "net_worth_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "net_worth_snapshots" ADD CONSTRAINT "net_worth_snapshots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "net_worth_snapshots" ADD CONSTRAINT "net_worth_snapshots_account_id_user_id_net_worth_accounts_id_user_id_fk" FOREIGN KEY ("account_id","user_id") REFERENCES "net_worth_accounts"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "net_worth_snapshots_user_account_date_unique" ON "net_worth_snapshots" USING btree ("user_id","account_id","as_of_date");--> statement-breakpoint
CREATE INDEX "net_worth_snapshots_user_date_idx" ON "net_worth_snapshots" USING btree ("user_id","as_of_date");