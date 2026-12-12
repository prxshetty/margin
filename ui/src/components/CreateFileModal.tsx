import React, { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'

interface CreateFileModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: (name: string) => Promise<void> | void
  /** The target folder the file will be placed in, shown in the subtitle */
  folder: string
  /** When true renders the folder-creation variant */
  isFolder?: boolean
  isCreating?: boolean
}

export const CreateFileModal: React.FC<CreateFileModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  folder,
  isFolder = false,
  isCreating = false,
}) => {
  const defaultName = isFolder ? '' : 'new-file.md'
  const [name, setName] = useState(defaultName)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Reset the field each time the modal opens (adjusting state during render,
  // not in an effect, avoids a second render with the stale name).
  const resetKey = `${isOpen}|${isFolder}`
  const [lastResetKey, setLastResetKey] = useState(resetKey)
  if (resetKey !== lastResetKey) {
    setLastResetKey(resetKey)
    if (isOpen) {
      setName(defaultName)
      setError(null)
    }
  }

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus()
          const val = inputRef.current.value
          const dotIdx = val.lastIndexOf('.')
          if (dotIdx > 0) {
            inputRef.current.setSelectionRange(0, dotIdx)
          } else {
            inputRef.current.select()
          }
        }
      }, 50)
      return () => clearTimeout(timer)
    }
  }, [isOpen, isFolder])

  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCreating) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, isCreating, onClose])

  if (!isOpen) return null

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (isCreating) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError(`${isFolder ? 'Folder' : 'File'} name cannot be empty`)
      return
    }
    if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('.')) {
      setError('Invalid name (avoid slashes and leading dots)')
      return
    }
    onConfirm(trimmed)
  }

  // Portaled: rendered inside the sidebar's transformed slide wrapper,
  // `fixed` would otherwise be trapped to the sidebar box instead of the
  // viewport, breaking the centered overlay.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[2px] animate-fade-in">
      <div className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-lg shadow-xl max-w-sm w-full p-4 space-y-3 text-[var(--text)]">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-[var(--text-heading)]">
            {isFolder ? 'New folder' : 'New file'}
          </h3>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            {isFolder
              ? 'A default manifest file will be created inside it.'
              : folder
              ? `Saved to ${folder}/.`
              : 'Saved to the workspace root.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
              {isFolder ? 'Folder Name' : 'File Name'}
            </label>
            <input
              ref={inputRef}
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (error) setError(null)
              }}
              disabled={isCreating}
              className="w-full px-3 py-1.5 bg-[var(--bg)] border border-[var(--border-subtle)] focus:border-[var(--accent-brown)] rounded-[6px] text-xs text-[var(--text)] placeholder-[var(--text-muted)] focus:outline-none transition-colors"
              placeholder={isFolder ? "e.g. world_building" : "e.g. chapter-2.md"}
            />
            {error && (
              <p className="text-[11px] text-[var(--danger)] mt-1 font-medium">{error}</p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isCreating}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isCreating || !name.trim()}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--accent-brown)] hover:opacity-90 text-[var(--text-inverse)] transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isCreating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Creating...</span>
                </>
              ) : (
                <span>Create</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
