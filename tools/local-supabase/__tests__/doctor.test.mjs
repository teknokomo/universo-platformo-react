import { describe, expect, it } from 'vitest'
import { formatDoctorReport, validateDoctorEnv, validateMaxLocksPerTransaction } from '../doctor.mjs'
import { redactLocalSupabaseOutput } from '../output.mjs'

const validEnv = {
    SUPABASE_URL: 'http://127.0.0.1:54321',
    SUPABASE_PUBLISHABLE_DEFAULT_KEY: 'anon-local-key',
    SERVICE_ROLE_KEY: 'service-role-local-key',
    SUPABASE_JWT_SECRET: 'local-jwt-secret-that-is-long-enough-for-tests',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '54322',
    DATABASE_USER: 'postgres',
    DATABASE_PASSWORD: 'postgres',
    DATABASE_NAME: 'postgres',
    PORT: '3000',
    CORS_ORIGINS: 'http://127.0.0.1:3000,http://localhost:3000'
}

describe('local Supabase doctor env validation', () => {
    it('accepts a complete local Supabase profile', () => {
        const result = validateDoctorEnv(validEnv)

        expect(result.supabaseUrl.toString()).toBe('http://127.0.0.1:54321/')
        expect(result.publicKey).toBe('anon-local-key')
    })

    it('rejects incomplete profiles before network checks run', () => {
        expect(() => validateDoctorEnv({ ...validEnv, SERVICE_ROLE_KEY: '' })).toThrow('SERVICE_ROLE_KEY')
    })

    it('rejects hosted Supabase URLs for local doctor mode', () => {
        expect(() => validateDoctorEnv({ ...validEnv, SUPABASE_URL: 'https://example.supabase.co' })).toThrow(
            'SUPABASE_URL must point to localhost or 127.0.0.1'
        )
    })

    it('rejects unexpectedly short JWT secrets', () => {
        expect(() => validateDoctorEnv({ ...validEnv, SUPABASE_JWT_SECRET: 'short' })).toThrow('SUPABASE_JWT_SECRET')
    })

    it('rejects a profile that cannot serve the local browser origin', () => {
        expect(() => validateDoctorEnv({ ...validEnv, CORS_ORIGINS: '' })).toThrow('CORS_ORIGINS')
        expect(() => validateDoctorEnv({ ...validEnv, CORS_ORIGINS: 'http://127.0.0.1:3000' })).toThrow(
            'CORS_ORIGINS must include the strict local application origins'
        )
        expect(() => validateDoctorEnv({ ...validEnv, CORS_ORIGINS: '*' })).toThrow(
            'CORS_ORIGINS must include the strict local application origins'
        )
    })
})

describe('local PostgreSQL lock capacity', () => {
    it('accepts the configured minimum and larger lock tables', () => {
        expect(validateMaxLocksPerTransaction('4096')).toBe(4096)
        expect(validateMaxLocksPerTransaction(8192)).toBe(8192)
    })

    it('rejects a running server that did not load the lock-table setting', () => {
        expect(() => validateMaxLocksPerTransaction('64')).toThrow(
            'PostgreSQL max_locks_per_transaction is 64; expected at least 4096. Restart local Supabase so supabase/config.toml is applied.'
        )
        expect(() => validateMaxLocksPerTransaction('invalid')).toThrow('max_locks_per_transaction is invalid')
    })
})

describe('local Supabase doctor report', () => {
    it('reports only secret presence and redacts provider error details', () => {
        const report = {
            envPath: '/tmp/e2e.env',
            profile: { target: 'e2e', projectId: 'universo-e2e', ports: { studio: 55323, db: 55322 } },
            env: {
                SUPABASE_URL: validEnv.SUPABASE_URL,
                SERVICE_ROLE_KEY: validEnv.SERVICE_ROLE_KEY,
                SUPABASE_JWT_SECRET: validEnv.SUPABASE_JWT_SECRET
            },
            results: [
                { name: 'postgres', ok: true, value: { max_locks_per_transaction: 4096 } },
                { name: 'auth-admin', ok: false, error: 'service_role_key=service-role-local-key' }
            ]
        }
        const output = formatDoctorReport(report)
        const sanitizedError = redactLocalSupabaseOutput(report.results[1].error)

        expect(output).toContain('SERVICE_ROLE_KEY: present')
        expect(output).toContain('SUPABASE_JWT_SECRET: present')
        expect(output).toContain('OK postgres: max_locks_per_transaction=4096')
        expect(output).not.toContain(validEnv.SERVICE_ROLE_KEY)
        expect(output).not.toContain(validEnv.SUPABASE_JWT_SECRET)
        expect(sanitizedError).not.toContain('service-role-local-key')
    })
})
