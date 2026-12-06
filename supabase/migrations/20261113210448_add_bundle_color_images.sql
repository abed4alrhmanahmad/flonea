-- ============================================================================
-- FLONEA migration 6: colour galleries for ready-made sets (addition to migration 2)
--
-- Single products keep each colour's gallery on product_colors.images. Ready-made
-- sets have no colours of their own (their choices come from the first item in the
-- set), but the frontend still lets a set show a different gallery per colour
-- (products.colorImages). This column holds that map for sets only:
--   { "<colour id>": ["<image ref>", ...], ... }
-- Additive only: adds one column and one check; nothing is dropped or rewritten.
-- ============================================================================

alter table public.products
  add column bundle_color_images jsonb not null default '{}'::jsonb;

alter table public.products
  add constraint products_bundle_color_images_object
    check (jsonb_typeof(bundle_color_images) = 'object'),
  add constraint products_bundle_color_images_bundles_only
    check (kind = 'bundle' or bundle_color_images = '{}'::jsonb);

comment on column public.products.bundle_color_images is
  'Ready-made sets only: gallery per colour id of the set''s first item. Single products use product_colors.images.';
