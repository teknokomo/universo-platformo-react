import { readFileSync } from 'fs'
import path from 'path'

const backendRoot = path.resolve(__dirname, '../../..')
const repositoryRoot = path.resolve(backendRoot, '../..')

describe('product runtime adapter boundary', () => {
    it('keeps product manifest interpretation out of the host scene loader', () => {
        const sceneLoader = readFileSync(path.join(backendRoot, 'src/realtime/realtimeSceneConfig.ts'), 'utf8')

        expect(sceneLoader).not.toMatch(/mmoomm|MMOOMM/u)
    })

    it('keeps product packages outside the neutral Platformo backend dependencies', () => {
        const backendPackage = JSON.parse(readFileSync(path.join(backendRoot, 'package.json'), 'utf8')) as {
            dependencies?: Record<string, string>
            devDependencies?: Record<string, string>
        }
        const dependencies = { ...backendPackage.dependencies, ...backendPackage.devDependencies }

        expect(Object.keys(dependencies)).not.toContain('@teknokomo/mmoomm-playcanvas')
        expect(Object.keys(dependencies)).not.toContain('@teknokomo/mmoomm-contracts')
    })

    it('marks published MMOOMM fixture manifests with an exact product identity selector', () => {
        const fixture = JSON.parse(
            readFileSync(path.join(repositoryRoot, 'tools/fixtures/metahubs-mmoomm-shadow-snapshot.json'), 'utf8')
        ) as {
            snapshot?: {
                playcanvasProjects?: {
                    scenes?: Array<{ payload?: { metadata?: { productId?: unknown } } }>
                    runtimeManifests?: Array<{ metadata?: { productId?: unknown } }>
                }
            }
        }
        const sceneProductIds = fixture.snapshot?.playcanvasProjects?.scenes?.map((scene) => scene.payload?.metadata?.productId)
        const productIds = fixture.snapshot?.playcanvasProjects?.runtimeManifests?.map((manifest) => manifest.metadata?.productId)

        expect(sceneProductIds).toEqual(['universo-mmoomm', 'universo-mmoomm'])
        expect(productIds).toEqual(['universo-mmoomm', 'universo-mmoomm'])
    })
})
