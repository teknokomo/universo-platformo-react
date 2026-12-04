import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'

import { LayoutAuthoringDetails, type LayoutAuthoringZone } from '../LayoutAuthoringDetails'

describe('LayoutAuthoringDetails widget authoring', () => {
    it('routes a selected Menu widget to its zone authoring callback', async () => {
        const user = userEvent.setup()
        const onAddWidgetRequest = jest.fn()
        const zones: LayoutAuthoringZone[] = [
            {
                zone: 'left',
                title: 'Left',
                items: [],
                availableWidgets: [{ key: 'menuWidget', label: 'Menu' }]
            }
        ]

        render(
            <LayoutAuthoringDetails
                dragHint='Drag widgets to reorder them.'
                emptyZoneLabel='No widgets in this zone.'
                addWidgetLabel='Add widget'
                availableWidgetsLabel='Available widgets'
                dragHandleLabel='Reorder widget'
                zones={zones}
                onDragEnd={jest.fn()}
                onAddWidgetRequest={onAddWidgetRequest}
            />
        )

        await user.click(screen.getByRole('button', { name: 'Add widget' }))
        await user.click(await screen.findByRole('menuitem', { name: 'Menu' }))

        expect(onAddWidgetRequest).toHaveBeenCalledWith('left', 'menuWidget')
    })
})
