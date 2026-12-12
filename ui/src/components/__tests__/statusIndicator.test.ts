import { describe, it, expect } from 'vitest'
import { getStatusIndicator } from '../FileSidebar'

describe('getStatusIndicator', () => {
  it('maps distinct Git states to distinct shapes and accessible labels', () => {
    expect(getStatusIndicator('unstaged_modified', false)).toEqual({
      shape: 'dot', label: 'Unstaged changes', short: 'Modified',
    })
    expect(getStatusIndicator('staged', false)).toEqual({
      shape: 'ring', label: 'Staged changes', short: 'Staged',
    })
    expect(getStatusIndicator('staged_modified', false)).toEqual({
      shape: 'ring-dot', label: 'Staged and unstaged changes', short: 'Staged + modified',
    })
    expect(getStatusIndicator('staged_renamed', false)).toEqual({
      shape: 'diamond', label: 'Rename detected', short: 'Renamed',
    })
    expect(getStatusIndicator('staged_renamed_modified', false)).toEqual({
      shape: 'diamond', label: 'Rename detected', short: 'Renamed',
    })
  })

  it('keeps staged and staged-modified distinguishable', () => {
    const staged = getStatusIndicator('staged', false)
    const stagedModified = getStatusIndicator('staged_modified', false)
    expect(staged?.shape).not.toBe(stagedModified?.shape)
    expect(staged?.label).not.toBe(stagedModified?.label)
  })

  it('treats both deletion paths as a distinct deletion state', () => {
    expect(getStatusIndicator('staged_deleted', false)?.shape).toBe('square')
    expect(getStatusIndicator('unstaged_deleted', false)?.label).toBe('Deletion detected')
    expect(getStatusIndicator('unstaged_modified', true)?.shape).toBe('square')
  })

  it('renders nothing for clean or untracked files', () => {
    expect(getStatusIndicator('clean', false)).toBeNull()
    expect(getStatusIndicator('untracked', false)).toBeNull()
    expect(getStatusIndicator(undefined, false)).toBeNull()
  })
})
