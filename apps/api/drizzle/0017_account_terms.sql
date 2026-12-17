ALTER TABLE "items" DROP CONSTRAINT "items_interest";--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "terms" jsonb;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "who" text;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "who_kind" text;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "for_id" uuid;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD COLUMN "who" text;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD COLUMN "who_kind" text;--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_for_id_items_id_fk" FOREIGN KEY ("for_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_interest" CHECK ("items"."interest_rate" is null or ("items"."kind" = 'account' and "items"."interest_rate" between 0 and 99999 and "items"."interest_day" between 1 and 31 and "items"."interest_since" is not null));