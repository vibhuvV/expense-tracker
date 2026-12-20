ALTER TABLE "transactions" ALTER COLUMN "category_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD COLUMN "payment_method" text;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD COLUMN "card_id" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "payment_method" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "card_id" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "is_refund" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_card_owner_fk" FOREIGN KEY ("card_id","user_id") REFERENCES "payment_cards"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_card_owner_fk" FOREIGN KEY ("card_id","user_id") REFERENCES "payment_cards"("id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recurring_rules_user_card_idx" ON "recurring_rules" USING btree ("user_id","card_id");--> statement-breakpoint
CREATE INDEX "transactions_user_card_idx" ON "transactions" USING btree ("user_id","card_id","date");--> statement-breakpoint
ALTER TABLE "recurring_rules" ADD CONSTRAINT "recurring_rules_payment_check" CHECK ((
      ("recurring_rules"."kind" = 'income' and coalesce("recurring_rules"."payment_method", 'cash_bank') = 'cash_bank' and "recurring_rules"."card_id" is null)
      or ("recurring_rules"."kind" = 'expense' and (
        (coalesce("recurring_rules"."payment_method", 'cash_bank') = 'cash_bank' and "recurring_rules"."card_id" is null)
        or ("recurring_rules"."payment_method" is not distinct from 'card' and "recurring_rules"."card_id" is not null)
      ))
    ));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_payment_check" CHECK ((
      ((
      ("transactions"."kind" = 'income' and coalesce("transactions"."payment_method", 'cash_bank') = 'cash_bank' and "transactions"."card_id" is null)
      or ("transactions"."kind" = 'expense' and (
        (coalesce("transactions"."payment_method", 'cash_bank') = 'cash_bank' and "transactions"."card_id" is null)
        or ("transactions"."payment_method" is not distinct from 'card' and "transactions"."card_id" is not null)
      ))
    ) and "transactions"."category_id" is not null and (not "transactions"."is_refund" or "transactions"."card_id" is not null))
      or ("transactions"."kind" = 'transfer' and "transactions"."category_id" is null and "transactions"."card_id" is not null
        and "transactions"."payment_method" is not distinct from 'cash_bank' and not "transactions"."is_refund"
        and "transactions"."recurring_rule_id" is null and "transactions"."recurring_occurrence_id" is null)
    ));