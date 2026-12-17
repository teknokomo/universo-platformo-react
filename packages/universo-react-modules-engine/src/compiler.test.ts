import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { compileModuleSource, compileScriptAssetEsm } from './compiler'

const createInput = (sourceCode: string, overrides: Record<string, unknown> = {}) => ({
    codename: 'quiz-widget',
    moduleRole: 'widget' as const,
    sourceKind: 'embedded' as const,
    sdkApiVersion: '0.1.0',
    capabilities: ['metadata.read', 'rpc.client'] as const,
    sourceCode,
    ...overrides
})

const createLibraryInput = (sourceCode: string, overrides: Record<string, unknown> = {}) =>
    createInput(sourceCode, {
        codename: 'shared-helpers',
        moduleRole: 'library',
        capabilities: ['metadata.read'],
        ...overrides
    })

const createNeighborCheckoutFixture = (): string => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'universo-neighbor-checkout-'))
    const sdkDir = path.join(cwd, 'node_modules', '@universo-react', 'extension-sdk')
    mkdirSync(sdkDir, { recursive: true })
    writeFileSync(
        path.join(sdkDir, 'package.json'),
        JSON.stringify({ name: '@universo-react/extension-sdk', version: '0.0.0', main: 'index.js' })
    )
    writeFileSync(
        path.join(sdkDir, 'index.js'),
        `class ExtensionModule { static neighborCheckout = 'neighbor-checkout-sdk' }
class SharedLibraryModule {}
const decorator = () => () => undefined
module.exports = {
    ExtensionModule,
    SharedLibraryModule,
    AtClient: decorator,
    AtServer: decorator,
    AtServerAndClient: decorator,
    OnEvent: decorator
}
`
    )
    return cwd
}

const VALID_SOURCE = `import { ExtensionModule, AtClient, AtServer } from '@universo-react/extension-sdk'

export default class ExampleModule extends ExtensionModule {
    @AtClient()
    async mount() {
        return { ready: true }
    }

    @AtServer()
    async submit(payload) {
        return payload
    }
}
`

const SERVER_AND_CLIENT_SOURCE = `import { ExtensionModule, AtServerAndClient } from '@universo-react/extension-sdk'

export default class SharedModule extends ExtensionModule {
    @AtServerAndClient()
    async ping() {
        return { ok: true }
    }
}
`

const POSTING_LIFECYCLE_SOURCE = `import { ExtensionModule, OnEvent } from '@universo-react/extension-sdk'

export default class EnrollmentPostingModule extends ExtensionModule {
    @OnEvent('beforePost')
    async buildMovements(payload) {
        return {
            movements: [
                {
                    ledgerCodename: 'ProgressLedger',
                    facts: [{ data: { Learner: payload.previousRow?.learner, ProgressDelta: 1 } }]
                }
            ]
        }
    }
}
`

const SAFE_SERVER_ONLY_QUIZ_SOURCE = `import { ExtensionModule, AtClient, AtServer } from '@universo-react/extension-sdk'

const QUESTION_BANK = [
    {
        id: 'mars',
        prompt: 'Which planet is known as the Red Planet?',
        options: [
            { id: 'a', label: 'Mars' },
            { id: 'b', label: 'Venus' },
            { id: 'c', label: 'Jupiter' },
            { id: 'd', label: 'Mercury' }
        ],
        correctOptionIds: ['a'],
        explanation: 'Mars appears red because of iron oxide on its surface.'
    }
]

export default class SpaceQuizModule extends ExtensionModule {
    @AtClient()
    async mount() {
        return await this.ctx.callServerMethod('loadQuiz', [])
    }

    @AtServer()
    async loadQuiz() {
        return {
            title: 'Space Quiz',
            questions: QUESTION_BANK.map((question) => ({
                id: question.id,
                prompt: question.prompt,
                options: question.options
            }))
        }
    }

    @AtServer()
    async submit(payload) {
        const question = QUESTION_BANK.find((entry) => entry.id === payload?.questionId)
        return {
            score: question ? 1 : 0,
            total: QUESTION_BANK.length,
            correct: true,
            explanation: question?.explanation ?? ''
        }
    }
}
`

const VALID_LIBRARY_SOURCE = `import { SharedLibraryModule } from '@universo-react/extension-sdk'

export default class SharedHelpers extends SharedLibraryModule {
    static formatValue(value: string) {
        return value.trim().toUpperCase()
    }
}
`

describe('compileModuleSource', () => {
    it('compiles embedded modules that stay within the supported SDK boundary', async () => {
        const artifact = await compileModuleSource(createInput(VALID_SOURCE))

        expect(artifact.manifest.className).toBe('ExampleModule')
        expect(artifact.manifest.methods).toEqual([
            { name: 'mount', target: 'client', eventName: null },
            { name: 'submit', target: 'server', eventName: null }
        ])
        expect(artifact.clientBundle).toContain('callServerMethod')
    })

    it('keeps AtServerAndClient methods available in both bundles', async () => {
        const artifact = await compileModuleSource(createInput(SERVER_AND_CLIENT_SOURCE))

        expect(artifact.manifest.methods).toEqual([{ name: 'ping', target: 'server_and_client', eventName: null }])
        expect(artifact.serverBundle).toContain('async ping()')
        expect(artifact.clientBundle).toContain('async ping()')
    })

    it('parses and bundles TSX module sources when the diagnostic filename ends with .tsx', async () => {
        const artifact = await compileModuleSource(
            createInput(
                `import { ExtensionModule, AtClient } from '@universo-react/extension-sdk'

export default class TsxWidgetModule extends ExtensionModule {
    @AtClient()
    async mount() {
        const node = <div data-ready="true" />
        return { ready: Boolean(node) }
    }
}
`,
                { diagnosticFileName: 'modules/metahub/tsx-widget.tsx' }
            )
        )

        expect(artifact.manifest.className).toBe('TsxWidgetModule')
        expect(artifact.clientBundle).toContain('data-ready')
    })

    it('keeps posting lifecycle capabilities and beforePost handlers in the manifest', async () => {
        const artifact = await compileModuleSource(
            createInput(POSTING_LIFECYCLE_SOURCE, {
                moduleRole: 'lifecycle',
                capabilities: ['records.read', 'metadata.read', 'lifecycle', 'posting', 'ledger.read', 'ledger.write']
            })
        )

        expect(artifact.manifest.capabilities).toEqual([
            'records.read',
            'metadata.read',
            'lifecycle',
            'posting',
            'ledger.read',
            'ledger.write'
        ])
        expect(artifact.manifest.methods).toEqual([{ name: 'buildMovements', target: 'server', eventName: 'beforePost' }])
        expect(artifact.serverBundle).toContain('ProgressLedger')
    })

    it('rejects unsupported sdkApiVersion values', async () => {
        await expect(
            compileModuleSource({
                ...createInput(VALID_SOURCE),
                sdkApiVersion: '2.0.0'
            })
        ).rejects.toThrow('Unsupported module sdkApiVersion "2.0.0". Supported versions: 0.1.0')
    })

    it('rejects unsupported static imports', async () => {
        await expect(compileModuleSource(createInput(`import { readFileSync } from 'node:fs'\n${VALID_SOURCE}`))).rejects.toThrow(
            /unsupported imports: "node:fs"/
        )
    })

    it('bundles the pinned neutral contracts Extension SDK import', async () => {
        const artifact = await compileModuleSource(
            createInput(`import { ExtensionModule, OnEvent } from '@teknokomo/platformo-react-contracts/extension-sdk'

export default class ContractsPostingModule extends ExtensionModule {
    @OnEvent('beforePost')
    async buildMovements() {
        return { movements: [] }
    }
}
`)
        )

        expect(artifact.manifest.methods).toEqual([{ name: 'buildMovements', target: 'server', eventName: 'beforePost' }])
        expect(artifact.serverBundle).not.toMatch(/(?:from\s*|require\(\s*)['"]@teknokomo\/platformo-react-contracts/u)
        expect(artifact.clientBundle).not.toMatch(/(?:from\s*|require\(\s*)['"]@teknokomo\/platformo-react-contracts/u)
        expect(artifact.manifest.packageImports ?? []).toEqual([])
    })

    it('rejects unapproved neutral contracts package subpaths', async () => {
        await expect(
            compileModuleSource(
                createInput(`import { ExtensionModule } from '@teknokomo/platformo-react-contracts/extension-sdk/private'\n${VALID_SOURCE}`)
            )
        ).rejects.toThrow(/unsupported imports: "@teknokomo\/platformo-react-contracts\/extension-sdk\/private"/)
    })

    it('externalizes declared executable package imports and records them in the manifest', async () => {
        const artifact = await compileModuleSource(
            createInput(
                `import { createStoppedMovementState } from '@universo-react/colyseus-server'
   import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'

   export default class ColyseusModule extends ExtensionModule {
       @AtServer()
       async createRoom() {
           return createStoppedMovementState({ x: 0, y: 0, z: 0 })
       }
   }
   `,
                {
                    allowedPackageImports: [
                        {
                            packageName: '@universo-react/colyseus-server',
                            version: '0.1.0',
                            targets: ['server']
                        }
                    ]
                }
            )
        )

        expect(artifact.manifest.packageImports).toEqual([
            {
                packageName: '@universo-react/colyseus-server',
                version: '0.1.0',
                targets: ['server']
            }
        ])
        expect(artifact.serverBundle).toContain('@universo-react/colyseus-server')
    })

    it('compiles fixed-tick movement exports for embedded server modules', async () => {
        const artifact = await compileModuleSource(
            createInput(
                `import { stepFixedTickMovement } from '@universo-react/colyseus-server'
   import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'

   export default class MovementModule extends ExtensionModule {
       @AtServer()
       async move() {
           return stepFixedTickMovement({ position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, target: null, speed: 0 }, 1, {
               cruiseSpeed: 5,
               acceleration: 5,
               deceleration: 5,
               arrivalRadius: 0.1
           });
       }
   }
   `,
                {
                    allowedPackageImports: [
                        {
                            packageName: '@universo-react/colyseus-server',
                            version: '0.1.0',
                            targets: ['server']
                        }
                    ]
                }
            )
        )

        expect(artifact.manifest.packageImports).toEqual([
            {
                packageName: '@universo-react/colyseus-server',
                version: '0.1.0',
                targets: ['server']
            }
        ])
        expect(artifact.serverBundle).toContain('stepFixedTickMovement')
        expect(artifact.clientBundle).not.toContain('@universo-react/colyseus-server')
    })

    it('compiles target-specific package imports without resolving them in the opposite bundle', async () => {
        const artifact = await compileModuleSource(
            createInput(
                `import { createMoveToPointIntent } from '@universo-react/colyseus-client'
   import { createStoppedMovementState } from '@universo-react/colyseus-server'
   import { ExtensionModule, AtClient, AtServer } from '@universo-react/extension-sdk'

   export default class FlightModule extends ExtensionModule {
       @AtClient()
       async mount() {
           return createMoveToPointIntent({ x: 1, y: 2, z: 3 }, 1)
       }

       @AtServer()
       async createRoom() {
           return createStoppedMovementState({ x: 0, y: 0, z: 0 })
       }
   }
   `,
                {
                    allowedPackageImports: [
                        {
                            packageName: '@universo-react/colyseus-client',
                            version: '0.1.0',
                            targets: ['client']
                        },
                        {
                            packageName: '@universo-react/colyseus-server',
                            version: '0.1.0',
                            targets: ['server']
                        }
                    ]
                }
            )
        )

        expect(artifact.clientBundle).toContain('@universo-react/colyseus-client')
        expect(artifact.clientBundle).not.toContain('@universo-react/colyseus-server')
        expect(artifact.serverBundle).toContain('@universo-react/colyseus-server')
        expect(artifact.serverBundle).not.toContain('@universo-react/colyseus-client')
    })

    it('rejects package exports that are not executable in the embedded runtime', async () => {
        await expect(
            compileModuleSource(
                createInput(
                    `import { Room } from '@universo-react/colyseus-server'
   import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'

   export default class ColyseusModule extends ExtensionModule {
       @AtServer()
       async createRoom() {
           return Room
       }
   }
   `,
                    {
                        allowedPackageImports: [
                            {
                                packageName: '@universo-react/colyseus-server',
                                version: '0.1.0',
                                targets: ['server']
                            }
                        ]
                    }
                )
            )
        ).rejects.toThrow(/not available in embedded module runtime: "Room"/)
    })

    it('rejects dynamic import expressions', async () => {
        await expect(
            compileModuleSource(
                createInput(`import { ExtensionModule, AtClient } from '@universo-react/extension-sdk'

export default class ExampleModule extends ExtensionModule {
    @AtClient()
    async mount() {
        return await import('node:fs')
    }
}
`)
            )
        ).rejects.toThrow(/dynamic import expressions/)
    })

    it('rejects CommonJS require calls', async () => {
        await expect(
            compileModuleSource(
                createInput(`import { ExtensionModule, AtClient } from '@universo-react/extension-sdk'

export default class ExampleModule extends ExtensionModule {
    @AtClient()
    async mount() {
        return require('node:fs')
    }
}
`)
            )
        ).rejects.toThrow(/CommonJS require\(\) calls/)
    })

    it('rejects top-level runtime bindings shared by client and server methods', async () => {
        await expect(
            compileModuleSource(
                createInput(`import { ExtensionModule, AtClient, AtServer } from '@universo-react/extension-sdk'

const QUESTIONS = [
    { id: 'q1', prompt: 'Which planet is known as the Red Planet?', correctOptionIds: ['a'] }
]

export default class ExampleModule extends ExtensionModule {
    @AtClient()
    async mount() {
        return QUESTIONS.map((question) => ({ id: question.id, prompt: question.prompt }))
    }

    @AtServer()
    async submit() {
        return QUESTIONS[0]?.correctOptionIds ?? []
    }
}
`)
            )
        ).rejects.toThrow(/cannot share top-level runtime bindings/i)
    })

    it('keeps server-only quiz data out of the client bundle when the source stays within target boundaries', async () => {
        const artifact = await compileModuleSource(createInput(SAFE_SERVER_ONLY_QUIZ_SOURCE))

        expect(artifact.clientBundle).not.toContain('Red Planet')
        expect(artifact.clientBundle).not.toContain('iron oxide')
        expect(artifact.clientBundle).not.toContain('correctOptionIds')
        expect(artifact.clientBundle).toContain('callServerMethod')
    })

    it('compiles pure shared libraries and keeps them decorator-free', async () => {
        const artifact = await compileModuleSource(createLibraryInput(VALID_LIBRARY_SOURCE))

        expect(artifact.manifest.moduleRole).toBe('library')
        expect(artifact.manifest.methods).toEqual([])
        expect(artifact.serverBundle).toContain('formatValue')
        expect(artifact.clientBundle).toContain('formatValue')
    })

    it('bundles @shared imports from the provided metahub library map', async () => {
        const artifact = await compileModuleSource(
            createInput(
                `import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'
import SharedHelpers from '@shared/shared-helpers'

export default class ExampleModule extends ExtensionModule {
    @AtServer()
    async submit() {
        return SharedHelpers.formatValue('  ok  ')
    }
}
`,
                {
                    sharedLibraries: {
                        'shared-helpers': {
                            codename: 'shared-helpers',
                            sourceCode: VALID_LIBRARY_SOURCE
                        }
                    }
                }
            )
        )

        expect(artifact.serverBundle).toContain('formatValue')
        expect(artifact.serverBundle).not.toContain("from '@shared/shared-helpers'")
        expect(artifact.serverBundle).not.toContain('require("@shared/shared-helpers")')
    })

    it('rejects library modules that use runtime decorators', async () => {
        await expect(
            compileModuleSource(
                createLibraryInput(`import { SharedLibraryModule, AtServer } from '@universo-react/extension-sdk'

export default class SharedHelpers extends SharedLibraryModule {
    @AtServer()
    async submit() {
        return { ok: true }
    }
}
`)
            )
        ).rejects.toThrow(/cannot use runtime decorators/i)
    })

    it('rejects library modules that access runtime ctx state', async () => {
        await expect(
            compileModuleSource(
                createLibraryInput(`import { SharedLibraryModule } from '@universo-react/extension-sdk'

export default class SharedHelpers extends SharedLibraryModule {
    static readState() {
        return this.ctx.metadata.getAttachedEntity()
    }
}
`)
            )
        ).rejects.toThrow(/cannot access this.ctx/i)
    })

    it('rejects circular @shared imports', async () => {
        await expect(
            compileModuleSource(
                createInput(
                    `import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'
import SharedA from '@shared/shared-a'

export default class ExampleModule extends ExtensionModule {
    @AtServer()
    async submit() {
        return SharedA.value()
    }
}
`,
                    {
                        sharedLibraries: {
                            'shared-a': {
                                codename: 'shared-a',
                                sourceCode: `import { SharedLibraryModule } from '@universo-react/extension-sdk'
import SharedB from '@shared/shared-b'

export default class SharedA extends SharedLibraryModule {
    static value() {
        return SharedB.value()
    }
}
`
                            },
                            'shared-b': {
                                codename: 'shared-b',
                                sourceCode: `import { SharedLibraryModule } from '@universo-react/extension-sdk'
import SharedA from '@shared/shared-a'

export default class SharedB extends SharedLibraryModule {
    static value() {
        return SharedA.value()
    }
}
`
                            }
                        }
                    }
                )
            )
        ).rejects.toThrow(/circular @shared imports/i)
    })
})

describe('compileScriptAssetEsm', () => {
    const validScriptSource = `import { Script } from 'playcanvas'

export class FlightControl extends Script {
    static scriptName = 'flightControl'

    update(dt) {
        this.elapsed = (this.elapsed ?? 0) + dt
    }
}
`

    it('compiles a PlayCanvas script as ESM while preserving the engine import', async () => {
        const artifact = await compileScriptAssetEsm({
            sourceCode: validScriptSource,
            diagnosticFileName: 'flight-control.mjs'
        })

        expect(artifact.code).toContain('from "playcanvas"')
        expect(artifact.code).toContain('var FlightControl = class extends Script')
        expect(artifact.scriptNames).toEqual(['flightControl'])
        expect(artifact.checksum).toMatch(/^[a-f0-9]{64}$/)
    })

    it('inlines allowlisted shared libraries into the script artifact', async () => {
        const artifact = await compileScriptAssetEsm({
            sourceCode: `import { Script } from 'playcanvas'
import { clampSpeed } from '@shared/flight-math'

export class FlightControl extends Script {
    static scriptName = 'flightControl'

    update(dt) {
        this.speed = clampSpeed(dt * 100)
    }
}
`,
            diagnosticFileName: 'flight-control.mjs',
            sharedLibraries: {
                'flight-math': {
                    codename: 'flight-math',
                    sourceCode: `export const clampSpeed = (value) => Math.min(25, Math.max(0, value))`,
                    diagnosticFileName: 'flight-math.mjs'
                }
            }
        })

        expect(artifact.code).toContain('Math.min(25')
        expect(artifact.code).not.toContain('from "@shared/flight-math"')
        expect(artifact.scriptNames).toEqual(['flightControl'])
    })

    it.each(['@universo-react/extension-sdk', '@teknokomo/platformo-react-contracts/extension-sdk'])(
        'strips the shared-library SDK marker import %s while inlining a library module',
        async (sdkSpecifier) => {
            const artifact = await compileScriptAssetEsm({
                sourceCode: `import { Script } from 'playcanvas'
import { clampSpeed } from '@shared/flight-math'

export class FlightControl extends Script {
    static scriptName = 'flightControl'

    update(dt) {
        this.speed = clampSpeed(dt * 100)
    }
}
`,
                diagnosticFileName: 'flight-control.mjs',
                sharedLibraries: {
                    'flight-math': {
                        codename: 'flight-math',
                        sourceCode: `import { SharedLibraryModule } from '${sdkSpecifier}'

export const clampSpeed = (value) => Math.min(25, Math.max(0, value))

export default class FlightMathLibrary extends SharedLibraryModule {}`,
                        diagnosticFileName: 'flight-math.ts'
                    }
                }
            })

            expect(artifact.code).not.toContain(sdkSpecifier)
            expect(artifact.code).toContain('Math.min(25')
        }
    )

    it('rejects unknown bare imports', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import leftPad from 'left-pad'\n${validScriptSource}\nvoid leftPad`,
                diagnosticFileName: 'unsupported-import.mjs'
            })
        ).rejects.toThrow(/Unsupported import in PlayCanvas script asset: "left-pad"/)
    })

    it('rejects the neutral contracts SDK import in a PlayCanvas script root', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { ExtensionModule } from '@teknokomo/platformo-react-contracts/extension-sdk'\n${validScriptSource}\nvoid ExtensionModule`,
                diagnosticFileName: 'unsupported-contract-sdk-import.mjs'
            })
        ).rejects.toThrow(/Unsupported import in PlayCanvas script asset: "@teknokomo\/platformo-react-contracts\/extension-sdk"/)
    })

    it.each(['./private.mjs', '../private.mjs', '/etc/passwd'])('rejects filesystem imports (%s)', async (specifier) => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import privateModule from '${specifier}'\n${validScriptSource}\nvoid privateModule`,
                diagnosticFileName: 'filesystem-import.mjs'
            })
        ).rejects.toThrow(/(?:Relative and absolute imports are not allowed|Could not resolve)/)
    })

    it('rejects missing shared libraries', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { missing } from '@shared/not-authored'\n${validScriptSource}\nvoid missing`,
                diagnosticFileName: 'missing-shared-library.mjs'
            })
        ).rejects.toThrow(/Shared library "@shared\/not-authored" not found in metahub/)
    })

    it('rejects circular shared-library imports before publishing the artifact', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { value } from '@shared/shared-a'\n${validScriptSource}\nvoid value`,
                diagnosticFileName: 'circular-flight-script.mjs',
                sharedLibraries: {
                    'shared-a': {
                        codename: 'shared-a',
                        sourceCode: `import { value } from '@shared/shared-b'\nexport { value }`
                    },
                    'shared-b': {
                        codename: 'shared-b',
                        sourceCode: `import { value } from '@shared/shared-a'\nexport { value }`
                    }
                }
            })
        ).rejects.toThrow(/Circular @shared imports detected: shared-a -> shared-b -> shared-a/)
    })

    it('surfaces script syntax errors with the diagnostic filename', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { Script } from 'playcanvas'\nexport class Broken extends Script {`,
                diagnosticFileName: 'broken-flight-script.mjs'
            })
        ).rejects.toThrow(/broken-flight-script\.mjs/)
    })

    it('requires exactly one exported PlayCanvas Script subclass with a static name', async () => {
        await expect(
            compileScriptAssetEsm({
                sourceCode: `export class NotAScript { static scriptName = 'notScript' }`,
                diagnosticFileName: 'not-a-script.mjs'
            })
        ).rejects.toThrow(/must extend Script/i)

        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { Script } from 'playcanvas'
export class First extends Script { static scriptName = 'first' }
export class Second extends Script { static scriptName = 'second' }
`,
                diagnosticFileName: 'multiple-scripts.mjs'
            })
        ).rejects.toThrow(/exactly one class/i)

        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { Script } from 'playcanvas'
export class MissingName extends Script {}
`,
                diagnosticFileName: 'missing-script-name.mjs'
            })
        ).rejects.toThrow(/static scriptName/i)
    })

    it('supports a default-exported Script subclass and rejects duplicate static names', async () => {
        const artifact = await compileScriptAssetEsm({
            sourceCode: `import { Script as PlayCanvasScript } from 'playcanvas'
export default class DefaultFlight extends PlayCanvasScript {
    static scriptName = 'defaultFlight'
}
`,
            diagnosticFileName: 'default-flight.mjs'
        })
        expect(artifact.scriptNames).toEqual(['defaultFlight'])

        await expect(
            compileScriptAssetEsm({
                sourceCode: `import { Script } from 'playcanvas'
export class Duplicate extends Script {
    static scriptName = 'first'
    static scriptName = 'second'
}
`,
                diagnosticFileName: 'duplicate-script-name.mjs'
            })
        ).rejects.toThrow(/static scriptName/i)
    })

    it('produces deterministic code and checksums for identical input', async () => {
        const input = { sourceCode: validScriptSource, diagnosticFileName: 'flight-control.mjs' }

        const first = await compileScriptAssetEsm(input)
        const second = await compileScriptAssetEsm(input)

        expect(second).toEqual(first)
    })

    it('canonicalizes esbuild stdin source comments before hashing', async () => {
        const artifact = await compileScriptAssetEsm({
            sourceCode: validScriptSource,
            diagnosticFileName: 'flightControl.mjs'
        })

        expect(artifact.code).toContain('// __universo_script_asset__/flightControl.mjs')
        expect(artifact.code).not.toMatch(/^\/\/ (?:\.\.\/)+__universo_script_asset__\//m)
    })
})

describe.sequential('compiler working-directory isolation', () => {
    it('compiles identical module artifacts from different cwd directories without using a neighboring checkout', async () => {
        const originalCwd = process.cwd()
        const emptyCwd = mkdtempSync(path.join(os.tmpdir(), 'universo-empty-cwd-'))
        const neighborCwd = createNeighborCheckoutFixture()
        const input = createInput(
            `import { ExtensionModule, AtServer } from '@universo-react/extension-sdk'
import SharedHelpers from '@shared/shared-helpers'

export default class ExampleModule extends ExtensionModule {
    @AtServer()
    async submit() {
        return SharedHelpers.formatValue('  ok  ')
    }
}
`,
            {
                sharedLibraries: {
                    'shared-helpers': {
                        codename: 'shared-helpers',
                        sourceCode: VALID_LIBRARY_SOURCE
                    }
                }
            }
        )

        try {
            const compileFrom = async (cwd: string) => {
                process.chdir(cwd)
                vi.resetModules()
                const { compileModuleSource: compile } = await import('./compiler')
                return compile(input)
            }

            const baseline = await compileFrom(originalCwd)
            const fromEmptyCwd = await compileFrom(emptyCwd)
            const fromNeighborCwd = await compileFrom(neighborCwd)

            expect(fromEmptyCwd).toEqual(baseline)
            expect(fromNeighborCwd).toEqual(baseline)
            expect(fromNeighborCwd.serverBundle).not.toContain('neighbor-checkout-sdk')
            expect(fromNeighborCwd.clientBundle).not.toContain('neighbor-checkout-sdk')
        } finally {
            process.chdir(originalCwd)
            rmSync(emptyCwd, { recursive: true, force: true })
            rmSync(neighborCwd, { recursive: true, force: true })
        }
    }, 15_000)

    it('compiles identical script assets from different cwd directories without using a neighboring checkout', async () => {
        const originalCwd = process.cwd()
        const emptyCwd = mkdtempSync(path.join(os.tmpdir(), 'universo-empty-cwd-'))
        const neighborCwd = createNeighborCheckoutFixture()
        const input = {
            sourceCode: `import { Script } from 'playcanvas'
import { clampSpeed } from '@shared/flight-math'

export class FlightControl extends Script {
    static scriptName = 'flightControl'

    update(dt) {
        this.speed = clampSpeed(dt * 100)
    }
}
`,
            diagnosticFileName: 'flight-control.mjs',
            sharedLibraries: {
                'flight-math': {
                    codename: 'flight-math',
                    sourceCode: `import { SharedLibraryModule } from '@universo-react/extension-sdk'
export const clampSpeed = (value) => Math.min(25, Math.max(0, value))
export default class FlightMathLibrary extends SharedLibraryModule {}`,
                    diagnosticFileName: 'flight-math.ts'
                }
            }
        }

        try {
            const compileFrom = async (cwd: string) => {
                process.chdir(cwd)
                vi.resetModules()
                const { compileScriptAssetEsm: compile } = await import('./compiler')
                return compile(input)
            }

            const baseline = await compileFrom(originalCwd)
            const fromEmptyCwd = await compileFrom(emptyCwd)
            const fromNeighborCwd = await compileFrom(neighborCwd)

            expect(fromEmptyCwd).toEqual(baseline)
            expect(fromNeighborCwd).toEqual(baseline)
        } finally {
            process.chdir(originalCwd)
            rmSync(emptyCwd, { recursive: true, force: true })
            rmSync(neighborCwd, { recursive: true, force: true })
        }
    })
})
