import type { SqlMigrationDefinition } from './1800000000000-CreateApplicationsSchema.sql'

const UUID_V7_CHECK = `
    substring(id::text FROM 15 FOR 1) = '7'
    AND lower(substring(id::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
`

export const createRuntimeMarketOrdersMigrationDefinition: SqlMigrationDefinition = {
    id: 'CreateRuntimeMarketOrders1800000000470',
    version: '1800000000470',
    summary: 'Persist scoped runtime market orders, unique fills, and ordered order events',
    up: [
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_market_orders (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    workspace_id UUID,
                    market_code VARCHAR(64) NOT NULL,
                    asset_code VARCHAR(64) NOT NULL,
                    currency_code VARCHAR(16) NOT NULL,
                    account_type VARCHAR(16) NOT NULL,
                    account_id UUID NOT NULL,
                    actor_user_id UUID NOT NULL,
                    side VARCHAR(4) NOT NULL,
                    limit_price_minor_units BIGINT NOT NULL,
                    original_quantity BIGINT NOT NULL,
                    remaining_quantity BIGINT NOT NULL,
                    status VARCHAR(24) NOT NULL DEFAULT 'open',
                    event_sequence BIGINT NOT NULL DEFAULT 0,
                    version INTEGER NOT NULL DEFAULT 1,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_market_orders_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_market_orders_application_fk FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_orders_scope_uk UNIQUE (application_id, id),
                    CONSTRAINT runtime_market_orders_market_code_ck CHECK (market_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_orders_asset_code_ck CHECK (asset_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_orders_currency_code_ck CHECK (currency_code ~ '^[A-Z][A-Z0-9._-]{0,15}$'),
                    CONSTRAINT runtime_market_orders_account_type_ck CHECK (account_type IN ('player', 'organization')),
                    CONSTRAINT runtime_market_orders_side_ck CHECK (side IN ('buy', 'sell')),
                    CONSTRAINT runtime_market_orders_price_ck CHECK (limit_price_minor_units > 0),
                    CONSTRAINT runtime_market_orders_quantity_ck CHECK (
                        original_quantity > 0 AND remaining_quantity >= 0 AND remaining_quantity <= original_quantity
                    ),
                    CONSTRAINT runtime_market_orders_status_ck CHECK (
                        status IN ('open', 'partially_filled', 'filled', 'cancelled', 'expired')
                    ),
                    CONSTRAINT runtime_market_orders_state_ck CHECK (
                        (status = 'open' AND remaining_quantity = original_quantity)
                        OR (status = 'partially_filled' AND remaining_quantity > 0 AND remaining_quantity < original_quantity)
                        OR (status IN ('filled', 'cancelled', 'expired') AND remaining_quantity = 0)
                    ),
                    CONSTRAINT runtime_market_orders_event_sequence_ck CHECK (event_sequence >= 0),
                    CONSTRAINT runtime_market_orders_version_ck CHECK (version > 0)
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_market_fills (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    settlement_key UUID NOT NULL UNIQUE,
                    application_id UUID NOT NULL,
                    workspace_id UUID,
                    market_code VARCHAR(64) NOT NULL,
                    asset_code VARCHAR(64) NOT NULL,
                    currency_code VARCHAR(16) NOT NULL,
                    maker_order_id UUID NOT NULL,
                    taker_order_id UUID NOT NULL,
                    price_minor_units BIGINT NOT NULL,
                    quantity BIGINT NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_market_fills_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_market_fills_settlement_uuid_v7_ck CHECK (
                        substring(settlement_key::text FROM 15 FOR 1) = '7'
                        AND lower(substring(settlement_key::text FROM 20 FOR 1)) IN ('8', '9', 'a', 'b')
                    ),
                    CONSTRAINT runtime_market_fills_application_fk FOREIGN KEY (application_id)
                        REFERENCES applications.obj_applications(id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_fills_maker_order_fk FOREIGN KEY (application_id, maker_order_id)
                        REFERENCES applications.obj_runtime_market_orders(application_id, id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_fills_taker_order_fk FOREIGN KEY (application_id, taker_order_id)
                        REFERENCES applications.obj_runtime_market_orders(application_id, id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_fills_orders_ck CHECK (maker_order_id <> taker_order_id),
                    CONSTRAINT runtime_market_fills_market_code_ck CHECK (market_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_fills_asset_code_ck CHECK (asset_code ~ '^[A-Z][A-Z0-9._-]{0,63}$'),
                    CONSTRAINT runtime_market_fills_currency_code_ck CHECK (currency_code ~ '^[A-Z][A-Z0-9._-]{0,15}$'),
                    CONSTRAINT runtime_market_fills_price_ck CHECK (price_minor_units > 0),
                    CONSTRAINT runtime_market_fills_quantity_ck CHECK (quantity > 0)
                )
            `
        },
        {
            sql: `
                CREATE TABLE IF NOT EXISTS applications.obj_runtime_market_order_events (
                    id UUID PRIMARY KEY DEFAULT public.uuid_generate_v7(),
                    application_id UUID NOT NULL,
                    order_id UUID NOT NULL,
                    sequence_no BIGINT NOT NULL,
                    event_type VARCHAR(64) NOT NULL,
                    actor_user_id UUID NOT NULL,
                    event_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT runtime_market_order_events_id_uuid_v7_ck CHECK (${UUID_V7_CHECK}),
                    CONSTRAINT runtime_market_order_events_order_fk FOREIGN KEY (application_id, order_id)
                        REFERENCES applications.obj_runtime_market_orders(application_id, id) ON DELETE RESTRICT,
                    CONSTRAINT runtime_market_order_events_sequence_uk UNIQUE (application_id, order_id, sequence_no),
                    CONSTRAINT runtime_market_order_events_sequence_ck CHECK (sequence_no > 0),
                    CONSTRAINT runtime_market_order_events_type_ck CHECK (event_type ~ '^[a-z][a-z0-9_.-]{0,63}$'),
                    CONSTRAINT runtime_market_order_events_payload_ck CHECK (jsonb_typeof(event_payload) = 'object')
                )
            `
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_market_orders_buy_book_idx ON applications.obj_runtime_market_orders (application_id, workspace_id, market_code, asset_code, currency_code, limit_price_minor_units DESC, created_at ASC, id ASC) WHERE side = 'buy' AND status IN ('open', 'partially_filled')`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_market_orders_sell_book_idx ON applications.obj_runtime_market_orders (application_id, workspace_id, market_code, asset_code, currency_code, limit_price_minor_units ASC, created_at ASC, id ASC) WHERE side = 'sell' AND status IN ('open', 'partially_filled')`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_market_fills_book_created_idx ON applications.obj_runtime_market_fills (application_id, workspace_id, market_code, asset_code, currency_code, created_at DESC, id DESC)`
        },
        {
            sql: `CREATE INDEX IF NOT EXISTS runtime_market_order_events_order_sequence_idx ON applications.obj_runtime_market_order_events (application_id, order_id, sequence_no DESC)`
        },
        {
            sql: `ALTER TABLE applications.obj_runtime_market_orders ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.obj_runtime_market_fills ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `ALTER TABLE applications.obj_runtime_market_order_events ENABLE ROW LEVEL SECURITY`
        },
        {
            sql: `REVOKE ALL ON TABLE applications.obj_runtime_market_orders, applications.obj_runtime_market_fills, applications.obj_runtime_market_order_events FROM PUBLIC, anon, authenticated`
        },
        {
            sql: `GRANT ALL ON TABLE applications.obj_runtime_market_orders, applications.obj_runtime_market_fills, applications.obj_runtime_market_order_events TO service_role`
        }
    ],
    down: [
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_market_order_events`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_market_fills`
        },
        {
            sql: `DROP TABLE IF EXISTS applications.obj_runtime_market_orders`
        }
    ]
}
