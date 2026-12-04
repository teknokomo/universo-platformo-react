import assert from 'node:assert/strict'
import test from 'node:test'
import { assertE2eCleanupPolicyIsSafe, normalizeCleanupMode } from './load-e2e-env.mjs'

const dedicatedLocalPolicy = {
    provider: 'local',
    isolation: 'dedicated',
    localSupabaseInstance: 'dedicated',
    localSupabaseStack: 'minimal',
    allowMainSupabase: false
}

const preserveInput = {
    envTarget: 'e2e',
    policy: dedicatedLocalPolicy,
    fullResetMode: 'off',
    cleanupMode: 'preserve',
    preserveRunId: 'rollback-2026-11-28'
}

test('cleanup mode defaults to cleanup and rejects unknown values', () => {
    assert.equal(normalizeCleanupMode(undefined), 'cleanup')
    assert.equal(normalizeCleanupMode(' PRESERVE '), 'preserve')
    assert.throws(() => normalizeCleanupMode('keep'), /Expected 'cleanup' or 'preserve'/u)
})

test('preserve mode accepts only an explicit dedicated local E2E rollback context', () => {
    assert.doesNotThrow(() => assertE2eCleanupPolicyIsSafe(preserveInput))
    assert.doesNotThrow(() =>
        assertE2eCleanupPolicyIsSafe({ ...preserveInput, cleanupMode: 'cleanup', preserveRunId: '', envTarget: 'test' })
    )
})

test('preserve mode fails closed for non-E2E, reset, non-local, shared and unidentified runs', () => {
    const invalidInputs = [
        { ...preserveInput, envTarget: 'test' },
        { ...preserveInput, fullResetMode: 'strict' },
        { ...preserveInput, policy: { ...dedicatedLocalPolicy, provider: 'hosted' } },
        { ...preserveInput, policy: { ...dedicatedLocalPolicy, isolation: 'main' } },
        { ...preserveInput, policy: { ...dedicatedLocalPolicy, localSupabaseInstance: 'dev' } },
        { ...preserveInput, preserveRunId: '' },
        { ...preserveInput, preserveRunId: '../escape' }
    ]
    for (const input of invalidInputs) assert.throws(() => assertE2eCleanupPolicyIsSafe(input), /E2E_CLEANUP_MODE=preserve/u)
})
