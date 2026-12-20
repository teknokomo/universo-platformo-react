import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

const notifyError = vi.fn()

vi.mock('@universo-react/template-mui', () => ({
    LocalizedInlineField: ({ label }: any) => <div data-testid='localized-inline-field'>{label}</div>,
    CodenameField: ({ label }: any) => <div data-testid='codename-field'>{label}</div>,
    useCodenameAutoFill: () => undefined,
    useViewPreference: (_key: string) => ['card', vi.fn()],
    DEFAULT_VIEW_STYLE: 'card',
    notifyError
}))

type TFn = (key: string, arg2?: unknown) => string

const makeT = (): TFn => {
    return (key: string, arg2?: unknown) => {
        if (typeof arg2 === 'string') return arg2
        if (arg2 && typeof arg2 === 'object' && typeof (arg2 as any).defaultValue === 'string') return (arg2 as any).defaultValue
        return key
    }
}

const makeVlc = (content: string) => ({
    _schema: 'v1',
    _primary: 'en',
    locales: { en: { content } }
})

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

describe('Action descriptors (coverage)', () => {
    beforeEach(() => {
        notifyError.mockClear()
        vi.clearAllMocks()
    })

    it('ConnectorActions edit/delete buildProps covers validation, save, delete and error branches', async () => {
        const mod = await import('../ConnectorActions')
        const descriptors = mod.default as any[]

        const edit = descriptors.find((d) => d.id === 'edit')
        const del = descriptors.find((d) => d.id === 'delete')
        expect(edit?.dialog?.buildProps).toBeTypeOf('function')
        expect(del?.onSelect).toBeTypeOf('function')

        const deferredUpdate = createDeferred<void>()
        const updateEntity = vi.fn(() => {
            void deferredUpdate.promise.catch(() => undefined)
            return Promise.resolve()
        })
        const refreshList = vi.fn(async () => undefined)
        const openDeleteDialog = vi.fn()
        const enqueueSnackbar = vi.fn()

        const ctx: any = {
            entity: { id: 'conn-1', name: 'Connector One', codename: 'connector-one', description: 'Desc' },
            uiLocale: 'en',
            t: makeT(),
            api: { updateEntity },
            helpers: { refreshList, openDeleteDialog, enqueueSnackbar },
            connectorMap: new Map([
                [
                    'conn-1',
                    {
                        id: 'conn-1',
                        applicationId: 'app-1',
                        codename: 'connector-one',
                        name: makeVlc('Connector One'),
                        description: makeVlc('Desc'),
                        createdAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString()
                    }
                ]
            ])
        }

        const props = edit.dialog.buildProps(ctx)

        // Extra fields render path (covers ConnectorEditFields component + hooks)
        const extraEl = props.extraFields({
            values: props.initialExtraValues,
            setValue: vi.fn(),
            isLoading: false,
            errors: props.validate?.(props.initialExtraValues) ?? {}
        })
        render(extraEl)

        // Validation branches
        expect(props.validate({ nameVlc: null, codename: '', sortOrder: 1 })).toMatchObject({
            nameVlc: 'Name is required'
        })
        expect(props.validate({ nameVlc: makeVlc('X'), codename: 'Bad Code', sortOrder: 0 })).toMatchObject({
            sortOrder: 'Enter a whole number greater than zero'
        })
        expect(props.validate({ nameVlc: makeVlc('X'), codename: 'Bad Code', sortOrder: 1 })).toBeNull()

        // canSave branches
        expect(props.canSave({ nameVlc: null, codename: 'ok', sortOrder: 1 })).toBe(false)
        expect(props.canSave({ nameVlc: makeVlc('X'), codename: '', sortOrder: 1 })).toBe(true)
        expect(props.canSave({ nameVlc: makeVlc('X'), codename: 'Bad Code', sortOrder: 1 })).toBe(true)
        expect(props.canSave({ nameVlc: makeVlc('X'), codename: 'good-code', sortOrder: 1 })).toBe(true)

        // Save success path
        await expect(
            props.onSave({
                nameVlc: makeVlc('Connector One'),
                descriptionVlc: makeVlc('Desc'),
                codename: '  good-code  ',
                sortOrder: 1
            })
        ).resolves.toBeUndefined()
        expect(updateEntity).toHaveBeenCalledWith(
            'conn-1',
            expect.objectContaining({
                namePrimaryLocale: 'en'
            })
        )

        deferredUpdate.resolve(undefined)

        // Delete wiring
        props.onDelete?.()
        expect(openDeleteDialog).toHaveBeenCalledWith(ctx.entity)
        await del.onSelect(ctx)
        expect(openDeleteDialog).toHaveBeenCalledWith(ctx.entity)
    }, 30000)

    it('ApplicationActions edit/copy/delete buildProps covers validate/canSave/save/delete branches', async () => {
        const mod = await import('../ApplicationActions')
        const descriptors = mod.default as any[]

        const edit = descriptors.find((d) => d.id === 'edit')
        const copy = descriptors.find((d) => d.id === 'copy')
        const del = descriptors.find((d) => d.id === 'delete')
        expect(edit?.dialog?.buildProps).toBeTypeOf('function')
        expect(copy?.dialog?.buildProps).toBeTypeOf('function')
        expect(del?.dialog?.buildProps).toBeTypeOf('function')

        const deferredUpdate = createDeferred<void>()
        const deferredCopy = createDeferred<void>()
        const deferredDelete = createDeferred<void>()
        const updateEntity = vi.fn(() => {
            void deferredUpdate.promise.catch(() => undefined)
            return Promise.resolve()
        })
        const copyEntity = vi.fn(() => {
            void deferredCopy.promise.catch(() => undefined)
            return Promise.resolve()
        })
        const deleteEntity = vi.fn(() => {
            void deferredDelete.promise.catch(() => undefined)
            return Promise.resolve()
        })
        const refreshList = vi.fn(async () => undefined)
        const openDeleteDialog = vi.fn()
        const enqueueSnackbar = vi.fn()

        const ctx: any = {
            entity: { id: 'app-1', name: 'My App', description: 'Desc' },
            uiLocale: 'en',
            t: makeT(),
            api: { updateEntity, copyEntity, deleteEntity },
            helpers: { refreshList, openDeleteDialog, enqueueSnackbar },
            applicationMap: new Map([
                [
                    'app-1',
                    {
                        id: 'app-1',
                        codename: 'my-app',
                        name: makeVlc('My App'),
                        description: makeVlc('Desc'),
                        createdAt: new Date().toISOString(),
                        updatedAt: new Date().toISOString()
                    }
                ]
            ])
        }

        const editProps = edit.dialog.buildProps(ctx)
        expect(editProps.validate({ nameVlc: null })).toMatchObject({ nameVlc: 'Name is required' })
        expect(editProps.validate({ nameVlc: makeVlc('X') })).toBeNull()
        expect(editProps.canSave({ nameVlc: null })).toBe(false)
        expect(editProps.canSave({ nameVlc: makeVlc('X') })).toBe(true)

        await expect(
            editProps.onSave({ nameVlc: makeVlc('My App'), descriptionVlc: makeVlc('Desc'), isPublic: true, workspacesEnabled: true })
        ).resolves.toBeUndefined()
        expect(updateEntity).toHaveBeenCalledWith(
            'app-1',
            expect.objectContaining({
                namePrimaryLocale: 'en',
                isPublic: true
            })
        )
        expect(updateEntity.mock.calls[0]?.[1]).not.toHaveProperty('workspacesEnabled')

        const copyProps = copy.dialog.buildProps(ctx)
        expect(copyProps.validate({ nameVlc: null })).toMatchObject({ nameVlc: 'Name is required' })
        expect(copyProps.canSave({ nameVlc: makeVlc('X') })).toBe(true)
        await expect(
            copyProps.onSave({
                nameVlc: makeVlc('My App (copy)'),
                descriptionVlc: makeVlc('Desc'),
                copyAccess: true,
                copyConnector: true,
                createSchema: false
            })
        ).resolves.toBeUndefined()
        expect(copyEntity).toHaveBeenCalledWith(
            'app-1',
            expect.objectContaining({
                namePrimaryLocale: 'en',
                copyConnector: true,
                createSchema: false,
                copyAccess: true
            })
        )

        editProps.onDelete?.()
        expect(openDeleteDialog).toHaveBeenCalledWith(ctx.entity)

        const delProps = del.dialog.buildProps(ctx)
        await expect(delProps.onConfirm()).resolves.toBeUndefined()
        expect(deleteEntity).toHaveBeenCalledWith('app-1')

        deferredUpdate.resolve(undefined)
        deferredCopy.resolve(undefined)
        deferredDelete.resolve(undefined)
    }, 30000)
})
