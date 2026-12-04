type EditorAssetDocumentIndexScope = {
    metahubId: string
    projectId: string
    sceneId: string | null
    userId: string
}

/** Shares an asset index build only while equivalent requests are still running. */
export const createInFlightEditorAssetDocumentIndexLoader = () => {
    const inFlight = new Map<string, Promise<ReadonlySet<number>>>()

    return (scope: EditorAssetDocumentIndexScope, loadDocumentIds: () => Promise<readonly number[]>): Promise<ReadonlySet<number>> => {
        const key = JSON.stringify([scope.metahubId, scope.projectId, scope.sceneId, scope.userId])
        const existing = inFlight.get(key)
        if (existing) return existing

        const current = Promise.resolve()
            .then(loadDocumentIds)
            .then((documentIds) => new Set(documentIds))
        inFlight.set(key, current)
        const clear = () => {
            if (inFlight.get(key) === current) inFlight.delete(key)
        }
        void current.then(clear, clear)
        return current
    }
}
