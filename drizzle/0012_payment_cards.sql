CREATE TABLE "payment_cards" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"issuer" text,
	"nickname" text,
	"last_four" text,
	"opening_date" date NOT NULL,
	"opening_amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"credit_limit_minor" bigint,
	"statement_day" integer,
	"due_day" integer,
	"revision" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_cards_id_user_id_unique" UNIQUE("id","user_id"),
	CONSTRAINT "payment_cards_name_check" CHECK (char_length("payment_cards"."name") between 1 and 60
    and "payment_cards"."name" !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
    and "payment_cards"."name" !~* '(^|[^[:alnum:]_])(pin|cvv2?|cvc2?|password|passcode|otp)([^[:alnum:]_]|$)' and char_length(regexp_replace("payment_cards"."name" collate "pg_unicode_fast", '[^[:digit:]]', '', 'g')) <= 4),
	CONSTRAINT "payment_cards_issuer_check" CHECK (char_length("payment_cards"."issuer") between 1 and 60
    and "payment_cards"."issuer" !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
    and "payment_cards"."issuer" !~* '(^|[^[:alnum:]_])(pin|cvv2?|cvc2?|password|passcode|otp)([^[:alnum:]_]|$)' and "payment_cards"."issuer" collate "pg_unicode_fast" !~ '[[:digit:]]'),
	CONSTRAINT "payment_cards_nickname_check" CHECK (char_length("payment_cards"."nickname") between 1 and 60
    and "payment_cards"."nickname" !~ '^[[:space:]]|[[:space:]]$|[[:cntrl:]]'
    and "payment_cards"."nickname" !~* '(^|[^[:alnum:]_])(pin|cvv2?|cvc2?|password|passcode|otp)([^[:alnum:]_]|$)' and char_length(regexp_replace("payment_cards"."nickname" collate "pg_unicode_fast", '[^[:digit:]]', '', 'g')) <= 4),
	CONSTRAINT "payment_cards_last_four_check" CHECK ("payment_cards"."last_four" ~ '^[0-9]{4}$'),
	CONSTRAINT "payment_cards_opening_date_check" CHECK ("payment_cards"."opening_date" between '0001-01-01' and '9999-12-31'),
	CONSTRAINT "payment_cards_opening_amount_minor_check" CHECK ("payment_cards"."opening_amount_minor" between -9000000000000000 and 9000000000000000),
	CONSTRAINT "payment_cards_currency_check" CHECK ("payment_cards"."currency" = 'INR'),
	CONSTRAINT "payment_cards_credit_limit_minor_check" CHECK ("payment_cards"."credit_limit_minor" between 1 and 9000000000000000),
	CONSTRAINT "payment_cards_statement_day_check" CHECK ("payment_cards"."statement_day" between 1 and 31),
	CONSTRAINT "payment_cards_due_day_check" CHECK ("payment_cards"."due_day" between 1 and 31),
	CONSTRAINT "payment_cards_revision_check" CHECK ("payment_cards"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_cards" ADD CONSTRAINT "payment_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_cards_user_archived_idx" ON "payment_cards" USING btree ("user_id","archived_at");