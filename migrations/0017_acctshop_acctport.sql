-- AcctShop moved from acctshop.com (no longer answers) to acctport.com: same shop, same API.
-- Paste into the Neon SQL editor; safe to run twice.
UPDATE "supplier" SET "api_url" = 'https://acctport.com', "updated_at" = now()
WHERE "slug" = 'acctshop' AND "api_url" <> 'https://acctport.com';
