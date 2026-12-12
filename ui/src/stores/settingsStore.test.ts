import { describe, expect, it } from 'vitest'
import { resolveParagraphSpacing } from './settingsStore'

describe('resolveParagraphSpacing', () => {
  it('defaults to normal when the setting is missing', () => {
    expect(resolveParagraphSpacing(undefined)).toBe('normal')
    expect(resolveParagraphSpacing(null)).toBe('normal')
  })

  it('defaults to normal for unknown values', () => {
    expect(resolveParagraphSpacing('huge')).toBe('normal')
    expect(resolveParagraphSpacing('')).toBe('normal')
    expect(resolveParagraphSpacing(42)).toBe('normal')
  })

  it('passes through known values', () => {
    expect(resolveParagraphSpacing('compact')).toBe('compact')
    expect(resolveParagraphSpacing('normal')).toBe('normal')
    expect(resolveParagraphSpacing('relaxed')).toBe('relaxed')
  })
})
