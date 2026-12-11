CREATE TABLE "fx_rates" (
	"date" date PRIMARY KEY NOT NULL,
	"values" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
