-- План статьи один для всех месяцев: из нескольких планов остается тот, что
-- действует в текущем месяце. Первый план действовал и на месяцы до него
CREATE TEMP TABLE "one_plan" ON COMMIT DROP AS
SELECT i."id" AS "item_id", i."book_id", n."month",
  coalesce(
    CASE WHEN n."month" > f."month"
      THEN (SELECT b."amount" FROM "budgets" b WHERE b."item_id" = i."id" AND b."month" <= n."month" ORDER BY b."month" DESC LIMIT 1)
      ELSE f."amount"
    END, 0) AS "amount"
FROM "items" i
JOIN "books" k ON k."id" = i."book_id"
CROSS JOIN LATERAL (SELECT date_trunc('month', now() AT TIME ZONE k."timezone")::date AS "month") n
LEFT JOIN LATERAL (SELECT b."month", b."amount" FROM "budgets" b WHERE b."item_id" = i."id" AND b."amount" > 0 ORDER BY b."month" LIMIT 1) f ON true
WHERE (SELECT count(*) FROM "budgets" b WHERE b."item_id" = i."id") > 1;--> statement-breakpoint
DELETE FROM "budgets" b USING "one_plan" p WHERE b."item_id" = p."item_id";--> statement-breakpoint
INSERT INTO "budgets" ("item_id", "book_id", "month", "amount") SELECT "item_id", "book_id", "month", "amount" FROM "one_plan";--> statement-breakpoint
-- Новый номер изменений: приложения заберут эти статьи заново
UPDATE "books" k SET "rev" = k."rev" + 1, "updated_at" = now() WHERE k."id" IN (SELECT "book_id" FROM "one_plan");--> statement-breakpoint
UPDATE "items" i SET "rev" = k."rev", "updated_at" = now() FROM "one_plan" p, "books" k WHERE i."id" = p."item_id" AND k."id" = i."book_id";
