-- Schema-relative migration (Architecture §Testing, ADR-0013): drizzle-kit
-- qualifies type and FK references with the source schema ("public"."users"),
-- which breaks the schema-per-process server-test harness — each process
-- migrates into its own schema and "public".users does not exist there. The
-- clauses below are therefore schema-relative (search_path), so the same
-- file applies to the dev database and every test schema.
-- NOTE for future migrations: strip `"public".` qualifications from type
-- and FK references when a generated migration reintroduces them.
-- The categories swap (unique index → unique constraint, same columns) makes
-- (id, user_id) FK-targetable for the composite foreign keys below; it does
-- not change which pairs are legal, so no data is rewritten.
CREATE TYPE "revision_action" AS ENUM('create', 'update', 'delete', 'restore');--> statement-breakpoint
CREATE TYPE "transaction_kind" AS ENUM('expense', 'income');--> statement-breakpoint
CREATE TABLE "entity_revisions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"action" "revision_action" NOT NULL,
	"diff" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entity_revisions_id_user_id_unique" UNIQUE("id","user_id")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_id_user_id_unique" UNIQUE("id","user_id")
);
--> statement-breakpoint
CREATE TABLE "transaction_tags" (
	"id" text NOT NULL,
	"user_id" text NOT NULL,
	"transaction_id" text NOT NULL,
	"tag_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_tags_pk" PRIMARY KEY("transaction_id","tag_id"),
	CONSTRAINT "transaction_tags_id_user_id_unique" UNIQUE("id","user_id")
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" "transaction_kind" NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"date" date NOT NULL,
	"category_id" text NOT NULL,
	"notes" text,
	"recurring_rule_id" text,
	"recurring_occurrence_id" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transactions_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "transactions_amount_minor_positive_check" CHECK ("transactions"."amount_minor" > 0),
	CONSTRAINT "transactions_notes_length_check" CHECK (char_length("transactions"."notes") <= 500)
);
--> statement-breakpoint
DROP INDEX "categories_id_user_id_unique";--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_id_user_id_unique" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "entity_revisions" ADD CONSTRAINT "entity_revisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_transaction_id_user_id_transactions_id_user_id_fk" FOREIGN KEY ("transaction_id","user_id") REFERENCES "transactions"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_tag_id_user_id_tags_id_user_id_fk" FOREIGN KEY ("tag_id","user_id") REFERENCES "tags"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_user_id_categories_id_user_id_fk" FOREIGN KEY ("category_id","user_id") REFERENCES "categories"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entity_revisions_user_entity_created_idx" ON "entity_revisions" USING btree ("user_id","entity_type","entity_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_user_lower_name_unique" ON "tags" USING btree ("user_id",lower("name"));--> statement-breakpoint
CREATE INDEX "transaction_tags_user_tag_idx" ON "transaction_tags" USING btree ("user_id","tag_id");--> statement-breakpoint
CREATE INDEX "transactions_user_date_idx" ON "transactions" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "transactions_user_category_idx" ON "transactions" USING btree ("user_id","category_id");