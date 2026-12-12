import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

interface Tip {
  text: string
  x: number
  y: number
  below: boolean
}

/**
 * One portal tooltip for every [data-tip] control. Avoids native title bubbles
 * and survives the sidebar's overflow-hidden containers.
 */
function clampToViewport(center: number, halfWidth: number): number {
  const margin = 8
  return Math.min(window.innerWidth - margin - halfWidth, Math.max(margin + halfWidth, center))
}

export function HoverTooltip() {
  const [tip, setTip] = useState<Tip | null>(null)

  useEffect(() => {
    const show = (target: EventTarget | null) => {
      const el = (target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null
      if (!el) return
      const text = el.dataset.tip
      if (!text) return
      const r = el.getBoundingClientRect()
      const below = r.top < 54
      // Estimate the bubble width from the text (~6 px/char) so centering
      // never pushes it past the viewport edge, e.g. for controls pinned to
      // the sidebar's left edge: clamp the CENTER, not by a fixed 20px.
      const halfWidth = text.length * 3 + 12
      setTip({
        text,
        x: clampToViewport(r.left + r.width / 2, halfWidth),
        y: below ? r.bottom + 8 : r.top - 8,
        below,
      })
    }
    const hide = (target?: EventTarget | null) => {
      const el = (target as HTMLElement | null)?.closest?.('[data-tip]') as HTMLElement | null
      if (!el) setTip(null)
    }
    const onOver = (e: MouseEvent) => show(e.target)
    const onOut = (e: MouseEvent) => hide(e.relatedTarget)
    const onFocus = (e: FocusEvent) => show(e.target)
    const onBlur = () => setTip(null)
    const dismiss = () => setTip(null)

    document.addEventListener('mouseover', onOver)
    document.addEventListener('mouseout', onOut)
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', onBlur)
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('mouseover', onOver)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', onBlur)
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [])

  if (!tip) return null
  return createPortal(
    <div
      role="tooltip"
      className="ht-tip"
      style={{
        left: tip.x,
        top: tip.y,
        transform: tip.below ? 'translateX(-50%)' : 'translate(-50%, -100%)',
      }}
    >
      {tip.text}
    </div>,
    document.body
  )
}
