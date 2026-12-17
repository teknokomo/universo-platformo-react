import { describe, expect, it } from 'vitest'
import { assertDomainObjects, assertDomainRowsMatchObjects } from './domain-validation'
import type { DomainObjectDefinition, DomainSeedRowDefinition } from './types'

const validateComponent = (component: Record<string, unknown>): void => {
    assertDomainObjects(
        {
            objects: [
                {
                    codename: 'NumericObject',
                    name: { en: 'Numeric Object', ru: 'Числовой объект' },
                    components: [{ codename: 'Amount', dataType: 'NUMBER', ...component }]
                }
            ]
        },
        'step.params'
    )
}

describe('MMOOMM generic domain NUMBER component validation', () => {
    it('accepts the supported precision boundaries and compatible scales', () => {
        expect(() => validateComponent({ precision: 1, scale: 0 })).not.toThrow()
        expect(() => validateComponent({ precision: 15, scale: 14 })).not.toThrow()
        expect(() => validateComponent({ scale: 3 })).not.toThrow()
    })

    it.each([0, 16, 1.5, '10'])('rejects precision %s outside integer bounds 1..15', (precision) => {
        expect(() => validateComponent({ precision })).toThrow(/precision/u)
    })

    it.each([{ precision: 1, scale: 1 }, { precision: 10, scale: 10 }, { precision: 15, scale: 15 }, { scale: 10 }])(
        'rejects a scale above precision minus one: %o',
        (component) => {
            expect(() => validateComponent(component)).toThrow(/at most one less than precision/u)
        }
    )

    it('rejects precision on a non-NUMBER component', () => {
        expect(() =>
            assertDomainObjects(
                {
                    objects: [
                        {
                            codename: 'TextObject',
                            name: { en: 'Text Object', ru: 'Текстовый объект' },
                            components: [{ codename: 'Name', dataType: 'STRING', precision: 8 }]
                        }
                    ]
                },
                'step.params'
            )
        ).toThrow(/only valid for NUMBER components/u)
    })

    it('accepts a generic numeric seed value within the declared scale', () => {
        const objects: DomainObjectDefinition[] = [
            {
                codename: 'NumericObject',
                name: { en: 'Numeric Object', ru: 'Числовой объект' },
                components: [{ codename: 'Amount', dataType: 'NUMBER', precision: 8, scale: 2 }]
            }
        ]
        const rows: DomainSeedRowDefinition[] = [{ objectCodename: 'NumericObject', key: 'amount', data: { Amount: 1234.56 } }]

        expect(() => assertDomainRowsMatchObjects(objects, rows, new Map(), 'step.params.rows')).not.toThrow()
        expect(() =>
            assertDomainRowsMatchObjects(objects, [{ ...rows[0]!, data: { Amount: 1234.567 } }], new Map(), 'step.params.rows')
        ).toThrow(/declared scale of 2/u)
        expect(() =>
            assertDomainRowsMatchObjects(objects, [{ ...rows[0]!, data: { Amount: 1_000_000 } }], new Map(), 'step.params.rows')
        ).toThrow(/declared precision of 8/u)
    })
})
