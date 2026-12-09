-- Demo seed data. Idempotent: safe to run again when this file changes.
CREATE TABLE IF NOT EXISTS products (
  id          serial PRIMARY KEY,
  sku         text UNIQUE NOT NULL,
  name        text NOT NULL,
  price_cents integer NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id         serial PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products(id),
  quantity   integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO products (sku, name, price_cents) VALUES
  ('MUG-001',  'Enamel mug',           1800),
  ('TEE-002',  'Organic cotton tee',   2900),
  ('CAP-003',  'Five-panel cap',       2400),
  ('BAG-004',  'Canvas tote',          1500),
  ('STK-005',  'Sticker pack',          600)
ON CONFLICT (sku) DO UPDATE SET name = EXCLUDED.name, price_cents = EXCLUDED.price_cents;

INSERT INTO orders (product_id, quantity)
SELECT p.id, q
FROM products p, generate_series(1, 3) AS q
WHERE NOT EXISTS (SELECT 1 FROM orders);
