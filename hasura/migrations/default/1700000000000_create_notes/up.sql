-- Example table backing the example `notes` module in apps/api.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.notes (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  title       text        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX notes_created_at_idx ON public.notes (created_at DESC);
