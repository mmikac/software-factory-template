-- Example seed (dev only). Apply with:
--   make hasura-seed
INSERT INTO public.notes (title, body)
VALUES ('Welcome', 'Seeded example note. Delete this file when the example module goes.')
ON CONFLICT DO NOTHING;
