import { resolvePoolMax } from '../poolConfig'

describe('resolvePoolMax', () => {
    it('reserves one additional connection while the full startup reset holds its advisory-lock connection', () => {
        expect(resolvePoolMax(1, true)).toBe(2)
    })

    it('keeps the configured pool size when the reset is disabled', () => {
        expect(resolvePoolMax(1, false)).toBe(1)
    })

    it('does not reduce an already sufficient pool during the reset', () => {
        expect(resolvePoolMax(5, true)).toBe(5)
    })
})
