import { describe, it, expect } from 'vitest'
import {
  type DecisionMap,
  type PersistedReview,
  type ReviewStorage,
  clearPersistedReview,
  countReview,
  deriveReviewed,
  diffHunks,
  hashContent,
  loadPersistedReview,
  matchesPersisted,
  persistReview,
  reconcileDecisions,
  rebuildDocument,
  reviewKey,
} from '../diffReview'

const BASE = 'a\nb\nc'
const CHANGED = 'a\nB\nc'

function fakeStorage(): ReviewStorage {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: (key) => { data.delete(key) },
  }
}

describe('diffHunks', () => {
  it('finds line-level changes with stable ids and section names', () => {
    const base = '# Chapter\n\nFirst line.\nSecond line.\n'
    const current = '# Chapter\n\nFirst line.\nChanged line.\n'
    const hunks = diffHunks(base, current)

    expect(hunks).toHaveLength(1)
    expect(hunks[0].tag).toBe('replace')
    expect(hunks[0].header).toContain('@@ -4 +4 @@')
    expect(hunks[0].section).toBe('Chapter')
    expect(hunks[0].added).toBe(1)
    expect(hunks[0].removed).toBe(1)
    expect(hunks[0].id).toMatch(/^h-[0-9a-f]{8}-3-0$/)
  })

  it('separates replacements from insertions', () => {
    const hunks = diffHunks(BASE, 'a\nB\nc\nd')
    expect(hunks.map((h) => h.tag)).toEqual(['replace', 'insert'])
  })

  it('keeps hunk ids stable when only the current text changes', () => {
    const first = diffHunks(BASE, 'a\nB\nc')
    const second = diffHunks(BASE, 'a\nBB\nc')
    expect(second.map((h) => h.id)).toEqual(first.map((h) => h.id))
    // A different base is a different review — ids must not collide.
    expect(diffHunks('a\nb\nc\n', 'a\nB\nc\n')[0].id).not.toBe(first[0].id)
  })

  it('produces no hunks for identical text', () => {
    expect(diffHunks(BASE, BASE)).toEqual([])
  })
})

describe('rebuildDocument', () => {
  it('accept, reject, edit and pending produce the right document', () => {
    const [hunk] = diffHunks(BASE, CHANGED)
    const id = hunk.id
    const decisions = (decision: string, editedContent?: string): DecisionMap => ({
      [id]: { id, decision: decision as DecisionMap[string]['decision'], editedContent },
    })

    expect(rebuildDocument(CHANGED, [hunk], {})).toBe(CHANGED)
    expect(rebuildDocument(CHANGED, [hunk], decisions('accepted'))).toBe(CHANGED)
    expect(rebuildDocument(CHANGED, [hunk], decisions('rejected'))).toBe(BASE)
    expect(rebuildDocument(CHANGED, [hunk], decisions('edited', 'X\nY'))).toBe('a\nX\nY\nc')
  })

  it('keeps other hunks when only one is decided', () => {
    const current = 'a\nB\nc\nD'
    const hunks = diffHunks('a\nb\nc\nd', current)
    expect(hunks).toHaveLength(2)
    const rebuilt = rebuildDocument(current, hunks, {
      [hunks[0].id]: { id: hunks[0].id, decision: 'rejected' },
      [hunks[1].id]: { id: hunks[1].id, decision: 'accepted' },
    })
    expect(rebuilt).toBe('a\nb\nc\nD')
  })
})

describe('counts and reviewed derivation', () => {
  const hunks = diffHunks(BASE, CHANGED)
  const id = hunks[0].id

  it('counts only undecided and edited changes', () => {
    expect(countReview(hunks, {})).toMatchObject({ total: 1, decided: 0, remaining: 1, added: 1, removed: 1 })
    expect(countReview(hunks, { [id]: { id, decision: 'accepted' } })).toMatchObject({
      decided: 1, remaining: 0, added: 0, removed: 0, accepted: 1,
    })
    expect(countReview(hunks, { [id]: { id, decision: 'edited', editedContent: 'X' } })).toMatchObject({
      decided: 1, remaining: 0, added: 1, removed: 1, edited: 1,
    })
  })

  it('requires every hunk decided and no pending AI edit', () => {
    const decided: DecisionMap = { [id]: { id, decision: 'accepted' } }
    expect(deriveReviewed(hunks, {}, false)).toBe(false)
    expect(deriveReviewed(hunks, decided, true)).toBe(false)
    expect(deriveReviewed(hunks, decided, false)).toBe(true)
    expect(deriveReviewed([], {}, false)).toBe(false)
  })
})

describe('persistence keys and invalidation', () => {
  const workspace = '/workshop/margin'
  const key = reviewKey(workspace, 'manuscript/ch_1.md', BASE)
  const hunks = diffHunks(BASE, CHANGED)
  const persisted: PersistedReview = {
    version: 1,
    key,
    workspace,
    filePath: 'manuscript/ch_1.md',
    baseHash: hashContent(BASE),
    hunkIds: hunks.map((h) => h.id),
    decisions: { [hunks[0].id]: { id: hunks[0].id, decision: 'accepted' } },
    savedAt: 0,
  }

  it('keys by workspace, file path and the exact base text', () => {
    expect(key).toContain(hashContent(BASE))
    expect(key).not.toBe(reviewKey('/other', 'manuscript/ch_1.md', BASE))
    expect(key).not.toBe(reviewKey(workspace, 'manuscript/ch_2.md', BASE))
    expect(key).not.toBe(reviewKey(workspace, 'manuscript/ch_1.md', `${BASE}\n`))
  })

  it('round-trips and clears the saved decisions', () => {
    const storage = fakeStorage()
    persistReview(storage, persisted)
    expect(loadPersistedReview(storage, key)).toEqual(persisted)
    clearPersistedReview(storage, key)
    expect(loadPersistedReview(storage, key)).toBeNull()
  })

  it('rejects malformed or mismatched state', () => {
    const storage = fakeStorage()
    storage.setItem(key, 'not json')
    expect(loadPersistedReview(storage, key)).toBeNull()
    storage.setItem(key, JSON.stringify({ ...persisted, key: 'some-other-key' }))
    expect(loadPersistedReview(storage, key)).toBeNull()
    storage.setItem(key, JSON.stringify({ ...persisted, version: 99 }))
    expect(loadPersistedReview(storage, key)).toBeNull()

    storage.setItem(key, JSON.stringify(persisted))
    expect(matchesPersisted(loadPersistedReview(storage, key)!, hunks)).toBe(true)
    expect(matchesPersisted(persisted, diffHunks(BASE, 'a\nB\nc\nd'))).toBe(false)
  })

  it('drops decisions whose hunk no longer exists', () => {
    const nextHunks = diffHunks(BASE, 'a\nB\nc\nd')
    const decisions: DecisionMap = {
      [hunks[0].id]: { id: hunks[0].id, decision: 'accepted' },
      stale: { id: 'stale', decision: 'rejected' },
    }
    const reconciled = reconcileDecisions(nextHunks, decisions)
    expect(reconciled[hunks[0].id].decision).toBe('accepted')
    expect(reconciled.stale).toBeUndefined()
    expect(reconciled[nextHunks[1].id]).toBeUndefined()
  })
})
