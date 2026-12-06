-- ============================================================================
-- FLONEA migration 8: reference data required by the storefront and checkout
--
-- Inserts the frontend's factory defaults for configuration only:
--   categories (data/catalog.js), core collections, store settings (store/seed.js
--   DEFAULT_SETTINGS), delivery methods (data/catalog.js SHIPPING), Build a Set steps
--   (store/seed.js DEFAULT_SET_BUILDER) and the Cash on Delivery payment method.
-- No products, orders or customer data are inserted. The demo "Studio Pick-up" method
-- is added DISABLED so customers can't choose it until the store really offers pick-up.
-- Plain INSERTs: this fails instead of overwriting if any row already exists.
-- ============================================================================

insert into public.categories (id, name, singular_name, blurb, image_ref, set_role, sort_order) values
  ('duvet-covers', 'Duvet Covers', 'Duvet Cover',  'Soft & breathable',         'duvetSage1',  'duvet',  1),
  ('pillows',      'Pillows',      'Pillow',       'Supportive & gentle',       'pillowPair',  'pillow', 2),
  ('pillowcases',  'Pillowcases',  'Pillowcase',   'Smooth against your skin',  'goldPillows', 'pillow', 3),
  ('bedding-sets', 'Bedding Sets', 'Bedding Set',  'Complete your sleep space', 'duvetWhite3', null,     4);

insert into public.collections (id, title, subtitle, image_ref, is_enabled, is_listed, is_core, sort_order) values
  ('duvet-covers', 'Duvet Covers',          'Soft layers. Healthier skin.',              'duvetSage2',    true, true, true, 1),
  ('pillows',      'Pillows & Pillowcases', 'Gentle support, night after night.',        'pillowStack',   true, true, true, 2),
  ('bedding-sets', 'Bedding Sets',          'Thoughtfully matched, ready for your bed.', 'sageHeadboard', true, true, true, 3);

insert into public.store_settings (
  id, store_name, logo_url, contact_email, contact_phone, contact_hours,
  social_instagram, social_facebook, social_pinterest, currency_code,
  free_shipping_threshold, low_stock_threshold, checkout_countries, default_country)
values (
  true, 'FLONEA', '', 'hello@flonea.example', '', 'Monday to Friday, 9:00–18:00',
  '', '', '', 'USD',
  100, 4,
  array['Lebanon', 'United Arab Emirates', 'Saudi Arabia', 'Qatar', 'Kuwait', 'Jordan',
        'Cyprus', 'France', 'United Kingdom', 'Germany', 'United States', 'Canada'],
  'Lebanon');

insert into public.shipping_methods (id, name, eta, price, free_over_threshold, is_enabled, sort_order) values
  ('standard', 'Standard Delivery', '3–5 business days',        8,  true,  true,  1),
  ('express',  'Express Delivery',  '1–2 business days',        18, false, true,  2),
  ('pickup',   'Studio Pick-up',    'Ready in 2 business days', 0,  false, false, 3);

insert into public.payment_methods (id, name, description, is_enabled, sort_order) values
  ('cash_on_delivery', 'Cash on Delivery', 'Pay in cash when your order is delivered.', true, 1);

insert into public.set_builder_roles (role, hint, max_quantity) values
  ('pillow', 'Each product is one complete item — choose its own size, material and colour.', 10),
  ('duvet',  'Choose the size, material and colour for your bed — it doesn’t have to match your pillows.', 1);
