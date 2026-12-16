-- Telegram bot in every site language. Run after 0015.
-- Paste into the Neon SQL editor; safe to run twice.

-- The language a customer picked in the bot (null = automatic) and the one their Telegram app reports.
ALTER TABLE "telegram_account" ADD COLUMN IF NOT EXISTS "language" text;
ALTER TABLE "telegram_account" ADD COLUMN IF NOT EXISTS "telegram_language" text;

-- Machine translations of the bot's text, one row per language and English string.
CREATE TABLE IF NOT EXISTS "bot_translation" (
  "lang" text NOT NULL,
  "hash" text NOT NULL,
  "source" text NOT NULL,
  "text" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "bot_translation_lang_hash_pk" PRIMARY KEY ("lang", "hash")
);
