// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Avatar } from './Avatar'

describe('Avatar', () => {
  it('réessaie la photo quand son URL change après une erreur de chargement', () => {
    const { container, rerender } = render(<Avatar name="Amina Nkomo" src="/avatar-indisponible.png" />)
    const failedImage = container.querySelector('img')
    expect(failedImage).not.toBeNull()

    fireEvent.error(failedImage!)
    expect(container.querySelector('img')).toBeNull()

    rerender(<Avatar name="Amina Nkomo" src="/avatar-nouveau.png" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/avatar-nouveau.png')
  })
})
