// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDeckStore } from '@/features/decks/lib/deckStore'
import type { Deck, DeckCard, OwnedMap } from '@/features/decks/types/deck'
import { ToastProvider } from '@/shared/ui/Toast'
import DeckListPage from './DeckListPage'

const abra: DeckCard = { category: 'pokemon', key: 'MEG-54', displayName: 'Abra MEG 54', quantity: 4 }
const fire: DeckCard = { category: 'energy', key: 'energy:fogo', displayName: 'Energia Fogo', quantity: 56 }

function ownedFor(cards: DeckCard[], missing = 0): OwnedMap {
  return Object.fromEntries(
    cards.map((c) => [c.key, { displayName: c.displayName, category: c.category, quantity: c.quantity - missing }]),
  )
}

function seed(decks: Deck[], owned: OwnedMap = {}) {
  getDeckStore().replaceAll({ decks, owned })
}

function renderPage() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <DeckListPage />
      </ToastProvider>
    </MemoryRouter>,
  )
}

beforeEach(() => seed([]))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DeckListPage', () => {
  it('shows an empty state with the new deck action when there are no decks', () => {
    renderPage()
    expect(screen.getByText('Nenhum deck salvo ainda.')).toBeTruthy()
    const actions = screen.getAllByRole('link', { name: 'Novo deck' })
    expect(actions.map((action) => action.getAttribute('href'))).toEqual(['/decks/new', '/decks/new'])
    expect(screen.getByRole('heading', { level: 1, name: 'Meus decks' })).toBeTruthy()
  })

  it('groups the new deck action in the page header', () => {
    renderPage()
    const group = screen.getByRole('group', { name: 'Ações dos decks' })
    expect(within(group).getByRole('link', { name: 'Novo deck' }).getAttribute('href')).toBe('/decks/new')
  })

  it('creates a deck from the clipboard through the header actions', async () => {
    const user = userEvent.setup()
    await navigator.clipboard.writeText(
      [
        'Pokémon: 4',
        '3 Abra MEG 54',
        '1 Abra meg 054',
        '',
        'Trainer: 2',
        '2 Fragmento Encantado PFL 94',
        '',
        'Energy: 54',
        '54 Energia Fogo',
        '',
        'Total Cards: 60',
      ].join('\r\n'),
    )
    seed([], ownedFor([abra]))
    renderPage()

    const group = screen.getByRole('group', { name: 'Ações dos decks' })
    await user.click(within(group).getByRole('button', { name: 'Importar do clipboard' }))

    const imported = await screen.findByRole('link', { name: /Deck importado/ })
    expect(within(imported).getByText('60/60')).toBeTruthy()
    expect(getDeckStore().getSnapshot()).toEqual({
      decks: [
        {
          id: expect.any(String),
          name: 'Deck importado',
          cards: [
            abra,
            {
              category: 'trainer',
              key: 'fragmento encantado',
              displayName: 'Fragmento Encantado',
              quantity: 2,
            },
            { ...fire, quantity: 54 },
          ],
        },
      ],
      owned: {
        ...ownedFor([abra]),
        'fragmento encantado': { category: 'trainer', displayName: 'Fragmento Encantado', quantity: 0 },
        [fire.key]: { category: 'energy', displayName: fire.displayName, quantity: 0 },
      },
    })
  })

  it('asks for category headings before importing a decklist without sections', async () => {
    const user = userEvent.setup()
    await navigator.clipboard.writeText('1 Abra MEG 54\n2 Fragmento Encantado PFL 94')
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Importar do clipboard' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Pokémon, Treinador ou Energia')
    expect(getDeckStore().getSnapshot()).toEqual({ decks: [], owned: {} })
  })

  it.each([
    { decklist: ' \n\t ', error: 'Nenhuma carta encontrada no clipboard' },
    { decklist: 'Pokémon:\n4 Abra MEG 54\n2 Linha sem impressão', error: 'exige nome, coleção e número' },
    { decklist: 'Pokémon:\n4 Abra MEG 54\n1 Mewtwo ZZZ 1', error: 'Coleção ZZZ não cadastrada' },
    { decklist: 'Pokémon:\n4 Abra MEG 54\n57 Abra MEG 54', error: 'Quantidade máxima para esta carta: 60' },
  ])('keeps existing decks and announces $error when the clipboard list is invalid', async ({ decklist, error }) => {
    const existing = { decks: [{ id: 'd1', name: 'Alakazam', cards: [abra] }], owned: ownedFor([abra]) }
    seed(existing.decks, existing.owned)
    const user = userEvent.setup()
    await navigator.clipboard.writeText(decklist)
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Importar do clipboard' }))

    expect((await screen.findByRole('alert')).textContent).toContain(error)
    expect(getDeckStore().getSnapshot()).toEqual(existing)
  })

  it('announces an error when clipboard read permission is denied', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'readText').mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
    renderPage()

    await user.click(screen.getByRole('button', { name: 'Importar do clipboard' }))

    expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível ler o clipboard')
    expect(getDeckStore().getSnapshot().decks).toEqual([])
  })

  it('shows a valid deck with a check, count and link to the editor', () => {
    const cards = [abra, fire]
    seed([{ id: 'd1', name: 'Alakazam', cards }], ownedFor(cards))
    renderPage()
    const link = screen.getByRole('link', { name: /Alakazam/ })
    expect(link.getAttribute('href')).toBe('/decks/d1')
    expect(within(link).getByText('60/60')).toBeTruthy()
    expect(within(link).getByRole('img', { name: 'Deck válido' })).toBeTruthy()
    expect(within(link).queryByText(/falta/)).toBeNull()
  })

  it('shows an invalid deck with an exclamation and no missing message', () => {
    seed([{ id: 'd1', name: 'Draft', cards: [abra] }], ownedFor([abra]))
    renderPage()
    const link = screen.getByRole('link', { name: /Draft/ })
    expect(within(link).getByRole('img', { name: 'Deck inválido' })).toBeTruthy()
    expect(within(link).getByText('4/60')).toBeTruthy()
    expect(within(link).queryByText(/falta/)).toBeNull()
  })

  it('flags a deck missing owned cards by icon and count, without a missing-cards sentence', () => {
    const cards = [abra, fire]
    seed([{ id: 'd1', name: 'Mega Absol', cards }], ownedFor(cards, 1))
    renderPage()
    const link = screen.getByRole('link', { name: /Mega Absol/ })
    expect(within(link).getByRole('img', { name: 'Deck inválido' })).toBeTruthy()
    expect(within(link).getByText('60/60')).toBeTruthy()
    expect(within(link).queryByText(/faltam/)).toBeNull()
  })

  it('lists the new deck action before the deck links', () => {
    seed([
      { id: 'd1', name: 'A', cards: [] },
      { id: 'd2', name: 'B', cards: [] },
    ])
    renderPage()
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(hrefs).toEqual(['/decks/new', '/decks/d1', '/decks/d2'])
  })
})
