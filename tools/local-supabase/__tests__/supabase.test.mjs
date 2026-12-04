import { describe, expect, it } from 'vitest'
import { redactLocalSupabaseOutput } from '../output.mjs'

describe('local Supabase CLI output', () => {
    it('redacts credential values from JSON and human-readable output', () => {
        const output = redactLocalSupabaseOutput(
            [
                JSON.stringify({
                    DB_URL: 'postgresql://postgres:db-password-marker@127.0.0.1:55322/postgres',
                    JWT_SECRET: 'jwt-secret-marker',
                    ANON_KEY: 'anon-key-marker',
                    PUBLISHABLE_KEY: 'publishable-key-marker',
                    SERVICE_ROLE_KEY: 'service-role-key-marker',
                    API_URL: 'http://127.0.0.1:55321'
                }),
                'service_role_key=human-readable-secret-marker'
            ].join('\n')
        )

        for (const secret of [
            'db-password-marker',
            'jwt-secret-marker',
            'anon-key-marker',
            'publishable-key-marker',
            'service-role-key-marker',
            'human-readable-secret-marker'
        ]) {
            expect(output).not.toContain(secret)
        }
        expect(output).toContain('"API_URL"')
        expect(output).toContain('http://127.0.0.1:55321')
        expect(output).toContain('<redacted>')
    })
})
