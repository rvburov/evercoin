CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"book_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"names" text[] DEFAULT '{}'::text[] NOT NULL,
	"item_id" uuid,
	"ask" boolean DEFAULT false NOT NULL,
	"manual" boolean DEFAULT false NOT NULL,
	"rev" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "hint" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "place" text;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "card" text;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memories_book_rev_idx" ON "memories" USING btree ("book_id","rev");--> statement-breakpoint
-- У кого уже подключен импорт из SMS, раздел «Для помощника» в карточках виден сразу
INSERT INTO "user_settings" ("user_id", "data")
SELECT "user_id", '{"memoryCards": true}'::jsonb FROM "sms_keys"
ON CONFLICT ("user_id") DO UPDATE SET "data" = "user_settings"."data" || '{"memoryCards": true}'::jsonb;
