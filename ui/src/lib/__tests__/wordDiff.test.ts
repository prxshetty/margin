import { describe, it, expect } from 'vitest'
import { tokenizeWords, wordDiff } from '../wordDiff'
import { diffSequences } from '../sequence'

describe('diffSequences', () => {
  it('handles empty sequences', () => {
    expect(diffSequences([], [])).toEqual([])
    expect(diffSequences([], ['a'])).toEqual([{ tag: 'insert', i1: 0, i2: 0, j1: 0, j2: 1 }])
    expect(diffSequences(['a'], [])).toEqual([{ tag: 'delete', i1: 0, i2: 1, j1: 0, j2: 0 }])
  })

  it('marks identical sequences as one equal op', () => {
    expect(diffSequences(['a', 'b'], ['a', 'b'])).toEqual([
      { tag: 'equal', i1: 0, i2: 2, j1: 0, j2: 2 },
    ])
  })

  it('merges adjacent delete+insert into replace', () => {
    const ops = diffSequences(['a', 'b', 'c'], ['a', 'x', 'c'])
    expect(ops).toEqual([
      { tag: 'equal', i1: 0, i2: 1, j1: 0, j2: 1 },
      { tag: 'replace', i1: 1, i2: 2, j1: 1, j2: 2 },
      { tag: 'equal', i1: 2, i2: 3, j1: 2, j2: 3 },
    ])
  })

  it('is deterministic with repeated tokens', () => {
    const ops = diffSequences(['a', 'a', 'a'], ['a', 'a'])
    expect(ops).toEqual([
      { tag: 'equal', i1: 0, i2: 2, j1: 0, j2: 2 },
      { tag: 'delete', i1: 2, i2: 3, j1: 2, j2: 2 },
    ])
  })
})

describe('tokenizeWords', () => {
  it('preserves whitespace and punctuation as tokens', () => {
    const tokens = tokenizeWords('The quick, brown fox.')
    expect(tokens.map((t) => t.text)).toEqual(['The', ' ', 'quick', ',', ' ', 'brown', ' ', 'fox', '.'])
    expect(tokens.map((t) => t.kind)).toEqual([
      'word', 'space', 'word', 'punct', 'space', 'word', 'space', 'word', 'punct',
    ])
  })

  it('keeps apostrophes and hyphens inside words', () => {
    const tokens = tokenizeWords("don't well-known")
    expect(tokens.map((t) => t.text)).toContain("don't")
    expect(tokens.map((t) => t.text)).toContain('well-known')
  })

  it('handles unicode words', () => {
    const tokens = tokenizeWords('café résumé naïve')
    expect(tokens.filter((t) => t.kind === 'word').map((t) => t.text)).toEqual(['café', 'résumé', 'naïve'])
  })
})

describe('wordDiff', () => {
  const slice = (text: string, ranges: { start: number; end: number }[]) =>
    ranges.map((r) => text.slice(r.start, r.end))

  it('marks only the changed words in the plan example', () => {
    const cur = 'The very quick brown fox!'
    const diff = wordDiff('The quick, brown fox.', cur)
    expect(slice(cur, diff.added)).toEqual(['very', '!'])
    expect(slice('The quick, brown fox.', diff.removed)).toEqual([',', '.'])
  })

  it('merges added words across a single space', () => {
    const cur = 'He pressed a palm to the elm, and listened.'
    const diff = wordDiff('He pressed a palm to the dying elm.', cur)
    expect(slice(cur, diff.added)).toEqual([', and listened'])
  })

  it('produces no marks for whitespace-only changes', () => {
    const diff = wordDiff('a b  c', 'a  b c')
    expect(diff.added).toEqual([])
    expect(diff.removed).toEqual([])
  })

  it('handles empty sides', () => {
    expect(wordDiff('', 'hello world').added).toHaveLength(1)
    expect(wordDiff('hello world', '').removed).toHaveLength(1)
    expect(wordDiff('', '')).toEqual({ added: [], removed: [] })
  })

  it('is deterministic with repeated words', () => {
    const a = wordDiff('the cat the dog', 'the dog the cat')
    const b = wordDiff('the cat the dog', 'the dog the cat')
    expect(a).toEqual(b)
  })
})
