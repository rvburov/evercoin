ALTER TABLE "items" ADD COLUMN "account_type" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_rate" integer;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_day" integer;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_payout_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_until" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_since" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_last" date;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "system" text;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_interest_payout_id_items_id_fk" FOREIGN KEY ("interest_payout_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_book_system_key" ON "items" USING btree ("book_id","system") WHERE "items"."system" is not null and "items"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_interest" CHECK ("items"."interest_rate" is null or ("items"."kind" = 'account' and "items"."interest_rate" between 1 and 99999 and "items"."interest_day" between 1 and 31 and "items"."interest_since" is not null));