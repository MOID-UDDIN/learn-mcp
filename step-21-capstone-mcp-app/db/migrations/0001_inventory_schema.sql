-- 0001_inventory_schema.sql
-- Normalized 3NF schema for Stockroom Inventory.
-- Every table carries org_id and composite (org_id, ...) foreign keys so
-- cross-tenant references are structurally impossible.

CREATE SCHEMA IF NOT EXISTS inventory;

CREATE TABLE IF NOT EXISTS inventory.suppliers (
  supplier_id     TEXT        NOT NULL,
  org_id          TEXT        NOT NULL,
  name            TEXT        NOT NULL,
  contact_email   TEXT        NOT NULL,
  lead_time_days  INTEGER     NOT NULL DEFAULT 5 CHECK (lead_time_days >= 0),
  payment_terms   TEXT        NOT NULL DEFAULT 'Net 30',
  notes           TEXT        NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS inventory.products (
  product_id            TEXT        NOT NULL,
  org_id                TEXT        NOT NULL,
  sku                   TEXT        NOT NULL,
  name                  TEXT        NOT NULL,
  category              TEXT        NOT NULL,
  unit_cost_cents       INTEGER     NOT NULL CHECK (unit_cost_cents >= 0),
  stock_on_hand         INTEGER     NOT NULL DEFAULT 0 CHECK (stock_on_hand >= 0),
  reorder_point         INTEGER     NOT NULL DEFAULT 10 CHECK (reorder_point >= 0),
  preferred_supplier_id TEXT,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, preferred_supplier_id)
    REFERENCES inventory.suppliers (org_id, supplier_id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_products_org_low_stock
  ON inventory.products (org_id, stock_on_hand, reorder_point);

CREATE TABLE IF NOT EXISTS inventory.stock_movements (
  movement_id   TEXT        NOT NULL,
  org_id        TEXT        NOT NULL,
  product_id    TEXT        NOT NULL,
  delta         INTEGER     NOT NULL CHECK (delta <> 0),
  reason        TEXT        NOT NULL CHECK (reason IN ('receipt', 'sale', 'adjustment', 'return')),
  reference_id  TEXT,
  recorded_by   TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id)
    REFERENCES inventory.products (org_id, product_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_org_product
  ON inventory.stock_movements (org_id, product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS inventory.purchase_orders (
  po_id        TEXT        NOT NULL,
  org_id       TEXT        NOT NULL,
  supplier_id  TEXT        NOT NULL,
  status       TEXT        NOT NULL CHECK (status IN ('draft', 'submitted', 'received', 'cancelled')),
  total_cents  INTEGER     NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  notes        TEXT        NOT NULL DEFAULT '',
  created_by   TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id),
  FOREIGN KEY (org_id, supplier_id)
    REFERENCES inventory.suppliers (org_id, supplier_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_org_status
  ON inventory.purchase_orders (org_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS inventory.purchase_order_items (
  org_id          TEXT    NOT NULL,
  po_id           TEXT    NOT NULL,
  product_id      TEXT    NOT NULL,
  quantity        INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id)
    REFERENCES inventory.purchase_orders (org_id, po_id)
    ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES inventory.products (org_id, product_id)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS inventory.company_playbooks (
  org_id         TEXT        NOT NULL PRIMARY KEY,
  reorder_rules  TEXT        NOT NULL DEFAULT '',
  approvers      TEXT        NOT NULL DEFAULT '',
  supplier_notes TEXT        NOT NULL DEFAULT '',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
