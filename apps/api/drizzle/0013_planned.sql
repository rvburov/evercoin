ALTER TABLE "repeat_rules" DROP CONSTRAINT "repeat_rules_amount";--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_mode" text DEFAULT 'operation' NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_pay_from_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_payment" bigint;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_item_id" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "interest_reminded" date;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD COLUMN "mode" text DEFAULT 'operation' NOT NULL;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD COLUMN "before" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD COLUMN "reminded" date;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_interest_pay_from_id_items_id_fk" FOREIGN KEY ("interest_pay_from_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_interest_item_id_items_id_fk" FOREIGN KEY ("interest_item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD CONSTRAINT "repeat_rules_before" CHECK ("repeat_rules"."before" between 0 and 30);--> statement-breakpoint
ALTER TABLE "repeat_rules" ADD CONSTRAINT "repeat_rules_amount" CHECK ("repeat_rules"."amount" > 0 or ("repeat_rules"."mode" = 'reminder' and "repeat_rules"."amount" = 0));