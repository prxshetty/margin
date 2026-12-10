import { useState } from 'react'
import { Check, ChevronDown, PanelLeft } from 'lucide-react'

interface PanelsControlProps {
  filesOpen: boolean
  aiOpen?: boolean
  onToggleFiles: () => void
  onToggleAi?: () => void
  /** Sidebar: split control with menu. Editor: icon only (files toggle). */
  variant: 'sidebar' | 'editor'
}

/**
 * Shared panel toggle: icon toggles the files sidebar, chevron opens a
 * menu for both panels. The chevron never triggers the icon's toggle.
 */
export function PanelsControl({ filesOpen, aiOpen, onToggleFiles, onToggleAi, variant }: PanelsControlProps) {
  const [menuOpen, setMenuOpen] = useState(false)

  if (variant === 'editor') {
    return (
      <button
        data-testid="panels-editor-toggle"
        onClick={onToggleFiles}
        aria-label={filesOpen ? 'Hide files panel' : 'Show files panel'}
        aria-pressed={filesOpen}
        data-tip={filesOpen ? 'Hide files panel' : 'Show files panel'}
        className={`flex items-center justify-center w-7 h-7 rounded-[6px] transition-colors cursor-pointer active:scale-[0.95] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
          filesOpen
            ? 'text-[var(--accent-brown)] bg-[var(--bg-icon)]/40 hover:text-[var(--text-heading)]'
            : 'text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-icon)]/40'
          }`}
      >
        <PanelLeft className="w-3.5 h-3.5" strokeWidth={2} />
      </button>
    )
  }

  return (
    <div className="relative flex items-center shrink-0">
      <button
        data-testid="panels-toggle"
        onClick={onToggleFiles}
        aria-label={filesOpen ? 'Hide files panel' : 'Show files panel'}
        aria-pressed={filesOpen}
        data-tip={filesOpen ? 'Hide files panel' : 'Show files panel'}
        className={`flex items-center justify-center w-7 h-7 shrink-0 rounded-[6px] transition-colors cursor-pointer active:scale-[0.95] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
          filesOpen
            ? 'text-[var(--accent-brown)]'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60'
          }`}
      >
        <PanelLeft className="w-3.5 h-3.5" strokeWidth={1.75} />
      </button>
      <button
        onClick={() => setMenuOpen((open) => !open)}
        aria-label="Panels menu"
        aria-expanded={menuOpen}
        data-tip="Panels"
        className={`flex items-center justify-center w-4 h-7 shrink-0 -ml-1 rounded-[6px] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
          menuOpen
            ? 'text-[var(--text-heading)]'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60'
          }`}
      >
        <ChevronDown className={`w-3 h-3 transition-transform duration-150 ${menuOpen ? 'rotate-180' : ''}`} strokeWidth={2} />
      </button>
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
          <div className="absolute right-0 top-full mt-1.5 z-50 w-44 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5">
            <button
              onClick={() => {
                onToggleFiles()
                setMenuOpen(false)
              }}
              aria-pressed={filesOpen}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
            >
              <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">Files Panel</span>
              {filesOpen && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
            </button>
            {onToggleAi && (
              <button
                onClick={() => {
                  onToggleAi()
                  setMenuOpen(false)
                }}
                aria-pressed={Boolean(aiOpen)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
              >
                <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">AI Assist</span>
                {aiOpen && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  )
}
