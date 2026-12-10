import { describe, it, expect, vi } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { diffHunks, hashContent, type ReviewState } from '../diffReview'
import { buildReviewDecorations } from '../reviewDecorations'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    heading: {
      group: 'block', content: 'inline*', attrs: { level: { default: 1 } },
      toDOM: (node) => [`h${node.attrs.level}`, 0],
    },
    text: { group: 'inline' },
    bulletList: { group: 'block', content: 'listItem+' },
    listItem: { content: 'paragraph block*' },
    hardBreak: { inline: true, group: 'inline', selectable: false },
  },
  marks: {
    bold: { toDOM: () => ['strong', 0] },
    italic: { toDOM: () => ['em', 0] },
  },
})

function para(text: string) {
  return { type: 'paragraph', content: [{ type: 'text', text }] }
}

const BASE = 'The fog settled thick over the wood.\n\nKaelen walked, his green eyes low.'
const CURRENT_MD = 'The fog settled thick over the wood.\n\nKaelen walked, his grey eyes low.'

function makeReview(overrides: Partial<ReviewState> = {}): ReviewState {
  return {
    key: 'test-key',
    workspace: '',
    filePath: 'chapters/chapter-1.md',
    baseContent: BASE,
    baseHash: hashContent(BASE),
    source: 'manual',
    hunks: diffHunks(BASE, CURRENT_MD),
    decisions: {},
    ...overrides,
  }
}

function currentDoc() {
  return schema.nodeFromJSON({
    type: 'doc',
    content: [
      para('The fog settled thick over the wood.'),
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Kaelen walked, his ' },
          { type: 'text', text: 'grey eyes low.', marks: [{ type: 'bold' }] },
        ],
      },
    ],
  })
}


function widgetsOf(set: ReturnType<typeof buildReviewDecorations>, docSize: number): HTMLElement[] {
  return set.find(0, docSize)
    .map((d) => {
      const td = (d as unknown as { type?: { toDOM?: unknown } }).type?.toDOM
      const el = typeof td === 'function' ? (td as () => unknown)() : td
      return el instanceof HTMLElement ? el : null
    })
    .filter(Boolean) as HTMLElement[]
}

describe('buildReviewDecorations', () => {
  it('marks only the changed word and keeps the ghost out of the document', () => {
    const doc = currentDoc()
    const set = buildReviewDecorations(doc, makeReview(), { onDecide: vi.fn() })
    const decos = set.find(0, doc.content.size)

    const markedTexts = decos
      .filter((d) => d.to > d.from)
      .map((d) => doc.textBetween(d.from, d.to))
    expect(markedTexts).toContain('grey')
    expect(markedTexts).not.toContain('green')

    const widgets = widgetsOf(set, doc.content.size)
    const ghost = widgets.find((w) => w.className.includes('review-ghost'))
    expect(ghost).toBeTruthy()
    expect(ghost?.textContent).toContain('green eyes')
    // Ghost is presentation only: the document itself never contains it.
    expect(doc.textContent).not.toContain('green')
  })

  it('wires Accept/Reject to the hunk decision handler', () => {
    const doc = currentDoc()
    const onDecide = vi.fn()
    const review = makeReview()
    const set = buildReviewDecorations(doc, review, { onDecide })
    const widgets = widgetsOf(set, doc.content.size)
    const actions = widgets.find((w) => w.querySelector('.dv-btn-accept'))
    expect(actions).toBeTruthy()
    // Actions render inline at the paragraph end, never as document content.
    const actionDeco = set.find(0, doc.content.size).find((d) => {
      const td = (d as unknown as { type?: { toDOM?: unknown; spec?: { inline?: boolean } } }).type
      const el = typeof td?.toDOM === 'function' ? (td.toDOM as () => unknown)() : td?.toDOM
      return el === actions
    })
    expect((actionDeco as unknown as { type?: { spec?: { inline?: boolean } } } | undefined)?.type?.spec?.inline).toBe(true)
    expect(actions!.getAttribute('contenteditable')).toBe('false')
    expect(doc.textContent).not.toContain('Accept')

    actions!.querySelector<HTMLButtonElement>('.dv-btn-accept')!.click()
    expect(onDecide).toHaveBeenCalledWith(review.hunks[0].id, 'accepted')

    actions!.querySelector<HTMLButtonElement>('.dv-btn-reject')!.click()
    expect(onDecide).toHaveBeenCalledWith(review.hunks[0].id, 'rejected')
  })

  it('renders no decorations for a decided hunk', () => {
    const doc = currentDoc()
    const review = makeReview()
    const decided = {
      ...review,
      decisions: { [review.hunks[0].id]: { id: review.hunks[0].id, decision: 'accepted' as const } },
    }
    const set = buildReviewDecorations(doc, decided, { onDecide: vi.fn() })
    const widgets = widgetsOf(set, doc.content.size)
    expect(widgets.some((w) => w.className.includes('review-ghost'))).toBe(false)
    expect(widgets.some((w) => w.querySelector('.dv-btn-accept'))).toBe(false)
  })

  it('still decorates pending hunks when an earlier hunk in the same group is decided', () => {
    // Two line-hunks inside one block-group (insert vs empty baseline);
    // deciding the first must not suppress decorations for the second.
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [para('Hero'), para('fix this here.')],
    })
    const base = ''
    const review: ReviewState = {
      key: 'k3', workspace: '', filePath: 'characters/hero.md', baseContent: base,
      baseHash: hashContent(base), source: 'manual',
      hunks: diffHunks(base, 'Hero\n\nfix this here.'), decisions: {},
    }
    const first = review.hunks[0]
    const decided: ReviewState = {
      ...review,
      decisions: { [first.id]: { id: first.id, decision: 'accepted' } },
    }
    const set = buildReviewDecorations(doc, decided, { onDecide: vi.fn() })
    const decos = set.find(0, doc.content.size)
    const marked = decos.filter((d) => d.to > d.from).map((d) => doc.textBetween(d.from, d.to))
    expect(marked.join(' ')).toContain('fix')
    const widgets = widgetsOf(set, doc.content.size)
    expect(widgets.some((w) => w.querySelector('.dv-btn-accept'))).toBe(true)
  })

  it('preserves heading type in the ghost for a changed heading', () => {
    const base = '# Old title\n\nBody text.'
    const doc = schema.nodeFromJSON({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'New title' }] },
        para('Body text.'),
      ],
    })
    const review: ReviewState = {
      key: 'k2', workspace: '', filePath: 'chapter.md', baseContent: base,
      baseHash: hashContent(base), source: 'manual',
      hunks: diffHunks(base, '# New title\n\nBody text.'), decisions: {},
    }
    const set = buildReviewDecorations(doc, review, { onDecide: vi.fn() })
    const widgets = widgetsOf(set, doc.content.size)
    const ghost = widgets.find((w) => w.className.includes('review-ghost'))
    expect(ghost?.querySelector('h1')).toBeTruthy()
    expect(ghost?.querySelector('h1')?.textContent).toContain('Old title')
  })
})
