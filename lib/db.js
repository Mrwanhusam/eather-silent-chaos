import { neon } from "@neondatabase/serverless";

let _sql;
const getSql = () => (_sql ||= neon(process.env.DATABASE_URL));

const norm = (rows) => (rows || []).map((r) => { const o = {}; for (const k in r) o[k] = r[k] instanceof Date ? r[k].toISOString() : r[k]; return o; });

const query = async (text, params = []) => norm(await getSql().query(text, params || []));
export const db = {
  query,
  many: query,
  one: async (text, params = []) => (await query(text, params))[0] || null,
  none: async (text, params = []) => { await query(text, params); },
};

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS eather_orders (
    id serial PRIMARY KEY,
    order_no text NOT NULL,
    name text, email text, phone text, address text, city text, zone text,
    payment text, reference text, promo text, lines text,
    subtotal double precision, shipping double precision, discount double precision, total double precision,
    status text NOT NULL DEFAULT 'New',
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE eather_orders ADD COLUMN IF NOT EXISTS items_json text`,
  `ALTER TABLE eather_orders ADD COLUMN IF NOT EXISTS wa_status text`,
  `ALTER TABLE eather_orders ADD COLUMN IF NOT EXISTS wa_message_id text`,
  `ALTER TABLE eather_orders ADD COLUMN IF NOT EXISTS edited_at timestamptz`,
  `CREATE UNIQUE INDEX IF NOT EXISTS eather_orders_order_no_uq ON eather_orders (order_no)`,
  `CREATE INDEX IF NOT EXISTS eather_orders_wa_msg_idx ON eather_orders (wa_message_id)`,
  `CREATE TABLE IF NOT EXISTS eather_rate_limits (
    id serial PRIMARY KEY,
    bucket text NOT NULL,
    ip text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS eather_rate_limits_idx ON eather_rate_limits (bucket, ip, created_at)`,
  `CREATE TABLE IF NOT EXISTS eather_tickets (
    id serial PRIMARY KEY,
    ticket_no text NOT NULL,
    name text, email text, phone text, order_no text, topic text, message text,
    status text NOT NULL DEFAULT 'Open',
    notes text,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE eather_tickets ADD COLUMN IF NOT EXISTS notes text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS eather_tickets_ticket_no_uq ON eather_tickets (ticket_no)`,
  `CREATE TABLE IF NOT EXISTS promo_codes (
    id serial PRIMARY KEY,
    code text NOT NULL,
    type text NOT NULL,
    percent integer,
    min_order integer,
    expires_at timestamptz,
    max_uses integer,
    once_per_customer boolean NOT NULL DEFAULT false,
    active boolean NOT NULL DEFAULT true,
    uses integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS promo_codes_code_uq ON promo_codes (upper(code))`,
  `CREATE TABLE IF NOT EXISTS promo_redemptions (
    id serial PRIMARY KEY,
    code_id integer NOT NULL,
    code text,
    phone text,
    once_key text,
    order_no text,
    discount double precision,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS promo_redemptions_once_uq ON promo_redemptions (code_id, once_key)`,
];

let _ready;
export function ensureSchema() {
  if (!_ready) {
    _ready = (async () => { for (const s of STATEMENTS) await getSql().query(s, []); })().catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}