import { createRuntimeMarketOrdersMigrationDefinition } from '../../platform/migrations'
import { applicationsSystemAppDefinition } from '../../platform/systemAppDefinition'

describe('runtime market orders platform migration', () => {
    it('registers durable scoped orders, fills, and ordered events in the fixed applications schema', () => {
        const upSql = createRuntimeMarketOrdersMigrationDefinition.up.map((statement) => statement.sql).join('\n')
        const downSql = createRuntimeMarketOrdersMigrationDefinition.down.map((statement) => statement.sql).join('\n')

        expect(createRuntimeMarketOrdersMigrationDefinition.version).toBe('1800000000470')
        expect(upSql).toContain('applications.obj_runtime_market_orders')
        expect(upSql).toContain('applications.obj_runtime_market_fills')
        expect(upSql).toContain('applications.obj_runtime_market_order_events')
        expect(upSql).toContain('DEFAULT public.uuid_generate_v7()')
        expect(upSql).toContain('settlement_key UUID NOT NULL UNIQUE')
        expect(upSql).toContain('UNIQUE (application_id, order_id, sequence_no)')
        expect(upSql).toContain("status = 'open' AND remaining_quantity = original_quantity")
        expect(upSql).toContain("status = 'partially_filled' AND remaining_quantity > 0 AND remaining_quantity < original_quantity")
        expect(upSql).toContain('limit_price_minor_units BIGINT NOT NULL')
        expect(upSql).toContain('remaining_quantity BIGINT NOT NULL')
        expect(upSql).toContain('ENABLE ROW LEVEL SECURITY')
        expect(upSql).toContain('FROM PUBLIC, anon, authenticated')
        expect(upSql).toContain('TO service_role')
        expect(downSql.indexOf('obj_runtime_market_order_events')).toBeLessThan(downSql.indexOf('obj_runtime_market_fills'))
        expect(downSql.indexOf('obj_runtime_market_fills')).toBeLessThan(downSql.indexOf('obj_runtime_market_orders'))
        expect(
            applicationsSystemAppDefinition.migrations.some(
                (migration) => migration.kind === 'sql' && migration.definition.id === createRuntimeMarketOrdersMigrationDefinition.id
            )
        ).toBe(true)
        expect(applicationsSystemAppDefinition.structureVersion).toBe('0.1.0')
        expect(applicationsSystemAppDefinition.configurationVersion).toBe('0.1.0')
    })
})
