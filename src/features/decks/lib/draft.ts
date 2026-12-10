import type { CollectionConfig } from '@/shared/types/domain'
import { normalizeName, parseCard } from './cardParser'
import { addDeckCard, totalQuantity } from './deckRules'
import { isCountAtLeast } from '@/features/decks/types/deck'
import type { CardCategory, Deck, DeckCard, OwnedMap, Result } from '@/features/decks/types/deck'
import { parseIntegerText } from '@/shared/lib/integer'
import { parseOwnedText } from './rowLogic'

export const NAME_REQUIRED = 'Informe o nome do deck'
export const OWNED_INVALID = 'Adquirido deve ser um número inteiro maior ou igual a zero'

/** One row of the in-memory draft: raw field texts, nothing validated or persisted yet. */
export interface DraftRow {
  id: string
  category: CardCategory
  quantityText: string
  text: string
  /**
   * null = no edit of the owned field in this draft, so it follows the stored owned map
   * (kept in sync with other tabs and Maintenance). A string is an edit and is written on save.
   */
  ownedText: string | null
  /** Key of the saved row this one came from, used to follow its stored owned quantity. */
  originalKey: string | null
}

export function newRow(category: CardCategory): DraftRow {
  return { id: crypto.randomUUID(), category, quantityText: '', text: '', ownedText: null, originalKey: null }
}

export function rowsFromDeck(deck: Deck): DraftRow[] {
  return deck.cards.map((card) => ({
    id: crypto.randomUUID(),
    category: card.category,
    quantityText: String(card.quantity),
    text: card.displayName,
    ownedText: null,
    originalKey: card.key,
  }))
}

/** The card a row describes, or null when its text or quantity is not valid yet. */
function rowToCard(row: DraftRow, collections: CollectionConfig): DeckCard | null {
  const parsed = parseCard(row.category, row.text, collections)
  const quantity = parseIntegerText(row.quantityText)
  if (!parsed.ok || quantity < 1) return null
  return { category: row.category, key: parsed.card.key, displayName: parsed.card.displayName, quantity }
}

/** A row with no quantity and no card is silently discarded on save. */
export function isBlankRow(row: DraftRow): boolean {
  return row.quantityText.trim() === '' && row.text.trim() === ''
}

/** The card of every row that parses, in draft order. A row with a blank quantity still gives a card (NaN). */
function draftCards(rows: DraftRow[], collections: CollectionConfig): DeckCard[] {
  const cards: DeckCard[] = []
  for (const row of rows) {
    const card = rowToCard(row, collections)
    if (card) cards.push(card)
  }
  return cards
}

/** The deck formed by every other row that is already a valid card, for per-row rule checks. */
export function otherRowsDeck(rows: DraftRow[], rowId: string, collections: CollectionConfig): Deck {
  return {
    id: '',
    name: '',
    cards: draftCards(
      rows.filter((row) => row.id !== rowId),
      collections,
    ),
  }
}

/** Cards the draft already holds: the quantities of the rows that parse as a card with a whole quantity. */
export function draftTotalQuantity(rows: DraftRow[], collections: CollectionConfig): number {
  return totalQuantity(draftCards(rows, collections).filter((card) => isCountAtLeast(card.quantity, 1)))
}

/** True when the draft differs from the saved deck in name, rows or edited owned quantities. */
export function isDirty(name: string, rows: DraftRow[], saved: Deck | undefined): boolean {
  if (name.trim() !== (saved?.name ?? '')) return true
  const current = rows.filter((row) => !isBlankRow(row))
  if (current.some((row) => row.ownedText !== null)) return true
  const cards = saved?.cards ?? []
  return (
    current.length !== cards.length ||
    current.some((row, index) => {
      const card = cards[index]
      return (
        row.category !== card.category ||
        row.quantityText.trim() !== String(card.quantity) ||
        row.text.trim() !== card.displayName
      )
    })
  )
}

export type DeckSaveResult =
  { ok: true; deck: Deck; owned: OwnedMap } | { ok: false; nameError: string | null; rowErrors: Record<string, string> }

/**
 * Turns the draft into the deck and the owned entries to write, or reports every error that stops
 * the save (all or nothing). Only data errors block; warnings never do. Owned is written only for
 * rows edited in the draft or without an owned record yet.
 */
export function buildDeckSave(
  draft: { id: string; name: string; rows: DraftRow[] },
  storedOwned: OwnedMap,
  collections: CollectionConfig,
): DeckSaveResult {
  const nameError = draft.name.trim() ? null : NAME_REQUIRED
  const rowErrors: Record<string, string> = {}
  let deck: Deck = { id: draft.id, name: draft.name.trim(), cards: [] }
  const owned: OwnedMap = {}

  for (const row of draft.rows) {
    if (isBlankRow(row)) continue
    const parsed = parseCard(row.category, row.text, collections)
    if (!parsed.ok) {
      rowErrors[row.id] = parsed.error
      continue
    }
    const card: DeckCard = {
      category: row.category,
      key: parsed.card.key,
      displayName: parsed.card.displayName,
      quantity: parseIntegerText(row.quantityText),
    }
    const added = addDeckCard(deck, card)
    if (!added.ok) {
      rowErrors[row.id] = added.error
      continue
    }
    // Keep the row in the running deck even when its owned value is invalid, so later duplicates
    // and the 60-card cap are still reported in the same attempt.
    deck = added.deck
    const ownedQuantity = parseOwnedText(row.ownedText ?? '')
    if (row.ownedText !== null && !isCountAtLeast(ownedQuantity, 0)) {
      rowErrors[row.id] = OWNED_INVALID
      continue
    }
    if (row.ownedText !== null || storedOwned[card.key] === undefined) {
      owned[card.key] = { displayName: card.displayName, category: card.category, quantity: ownedQuantity }
    }
  }

  if (nameError || Object.keys(rowErrors).length > 0) return { ok: false, nameError, rowErrors }
  return { ok: true, deck, owned }
}

const DECKLIST_CATEGORIES = new Map<string, CardCategory>([
  ['pokemon', 'pokemon'],
  ['trainer', 'trainer'],
  ['treinador', 'trainer'],
  ['treinadores', 'trainer'],
  ['energy', 'energy'],
  ['energia', 'energy'],
  ['energias', 'energy'],
])

/** Reads a pasted decklist into the same atomic save as a deck built in the editor. */
export function buildDeckImport(
  decklist: string,
  id: string,
  storedOwned: OwnedMap,
  collections: CollectionConfig,
): Result<{ deck: Deck; owned: OwnedMap }> {
  let category: CardCategory | undefined
  const cards = new Map<string, DeckCard>()

  for (const [index, rawLine] of decklist.split(/\r\n|\r|\n/).entries()) {
    const line = rawLine.trim()
    if (!line) continue

    const heading = /^([^:]+):\s*\d*$/.exec(line)
    if (heading) {
      const label = normalizeName(heading[1])
      const nextCategory = DECKLIST_CATEGORIES.get(label)
      if (nextCategory) {
        category = nextCategory
        continue
      }
      if (label === 'total cards' || label === 'total de cartas' || label === 'total') continue
    }

    if (!category) {
      return { ok: false, error: `Linha ${index + 1}: coloque a carta em uma seção Pokémon, Treinador ou Energia` }
    }

    const [quantityText, ...cardTokens] = line.split(/\s+/)
    const quantity = parseIntegerText(quantityText)
    if (!isCountAtLeast(quantity, 1) || cardTokens.length === 0) {
      return { ok: false, error: `Linha ${index + 1}: use quantidade e nome da carta` }
    }

    const cardText = cardTokens.join(' ')
    // Exported trainers can include a printing, but the deck model identifies them by name.
    const printedTrainer = category === 'trainer' ? parseCard('pokemon', cardText, collections) : null
    const parsed = parseCard(category, printedTrainer?.ok ? printedTrainer.card.name : cardText, collections)
    if (!parsed.ok) return { ok: false, error: `Linha ${index + 1}: ${parsed.error}` }

    const { key, displayName } = parsed.card
    const existing = cards.get(key)
    if (existing && existing.category !== category) {
      return { ok: false, error: `Linha ${index + 1}: carta repetida em outra categoria` }
    }
    if (existing) {
      existing.quantity += quantity
    } else {
      cards.set(key, { key, displayName, category, quantity })
    }
  }

  if (!cards.size) return { ok: false, error: 'Nenhuma carta encontrada no clipboard' }

  const deck: Deck = { id, name: 'Deck importado', cards: [...cards.values()] }
  const result = buildDeckSave({ id, name: deck.name, rows: rowsFromDeck(deck) }, storedOwned, collections)
  if (result.ok) return result
  return { ok: false, error: Object.values(result.rowErrors)[0] ?? 'Não foi possível importar o deck' }
}
