CREATE SEQUENCE "public"."chat_rev" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"user_id" integer NOT NULL,
	"id" text NOT NULL,
	"who" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"body" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"search" text DEFAULT '' NOT NULL,
	"sms_id" bigint,
	"n" bigint GENERATED ALWAYS AS IDENTITY (sequence name "chat_messages_n_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"rev" bigint DEFAULT nextval('chat_rev') NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_messages_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_sms_id_sms_messages_id_fk" FOREIGN KEY ("sms_id") REFERENCES "public"."sms_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_messages_user_at" ON "chat_messages" USING btree ("user_id","at","n");--> statement-breakpoint
CREATE INDEX "chat_messages_user_rev" ON "chat_messages" USING btree ("user_id","rev");--> statement-breakpoint
CREATE INDEX "chat_messages_sms" ON "chat_messages" USING btree ("sms_id");--> statement-breakpoint
-- SMS, пришедшие до переписки в аккаунте: сама SMS и ответ по ее состоянию
INSERT INTO "chat_messages" ("user_id", "id", "who", "at", "body", "search", "sms_id")
SELECT "user_id", 'sms-' || "id", 'sms', "received_at",
  jsonb_build_object('sender', "sender", 'text', "text"),
  regexp_replace(replace(lower("sender" || ' ' || "text"), 'ё', 'е'), '(\d)[\s\u00a0\u202f]+(?=\d)', '\1', 'g'), "id"
FROM "sms_messages" ORDER BY "id";--> statement-breakpoint
INSERT INTO "chat_messages" ("user_id", "id", "who", "at", "body", "search", "sms_id")
SELECT "user_id", 'sms-' || "id" || '-' || "status", 'bot', "received_at",
  jsonb_build_object('sms', jsonb_build_object('status', "status", 'reason', "reason", 'reply', "reply", 'operationId', "operation_id")),
  regexp_replace(replace(lower(coalesce("reply"->>'title', '') || ' ' || coalesce("reply"->>'text', '') || ' ' || coalesce("reply"->>'facts', '')), 'ё', 'е'), '(\d)[\s\u00a0\u202f]+(?=\d)', '\1', 'g'), "id"
FROM "sms_messages" WHERE coalesce("reason", '') <> 'parsing' ORDER BY "id";
