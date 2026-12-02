-- A new mercadillo holds 10 listings at once (was 20); existing ones keep theirs, changed in Admin → Socios.
ALTER TABLE "Partner" ALTER COLUMN "maxListings" SET DEFAULT 10;
