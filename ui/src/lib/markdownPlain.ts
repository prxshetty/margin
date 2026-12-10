/**
 * Markdown source helpers for the review decoration layer: paragraph
 * splitting shared with the merge engine, plus lossy plain-text/block-kind
 * extraction so a source paragraph can be compared with the rendered
 * editor block that came from it.
 */

export function splitParas(text: string): string[] {
  return text.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length > 0)
}

export type BlockKind =
  | 'paragraph'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'list'
  | 'blockquote'
  | 'code'

function stripInline(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)\*([^*]+)\*/g, '$1$2')
    .replace(/(^|\s)_([^_]+)_/g, '$1$2')
}

function stripLineMarker(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s{0,3}>\s?/, '')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/^\s*\d+[.)]\s+/, '')
}

/** Plain text of a source paragraph (markers and inline formatting removed). */
export function plainBlockText(sourcePara: string): string {
  const out: string[] = []
  let inFence = false
  for (const rawLine of sourcePara.split('\n')) {
    if (/^\s*```/.test(rawLine)) {
      inFence = !inFence
      continue
    }
    if (!inFence && /^\s*([-*_])(\s*\1){2,}\s*$/.test(rawLine)) {
      out.push('')
      continue
    }
    out.push(stripInline(stripLineMarker(rawLine)))
  }
  return out.join('\n')
}

export function blockKind(sourcePara: string): BlockKind {
  const first = sourcePara.split('\n').find((l) => l.trim().length > 0) ?? ''
  const heading = /^\s{0,3}(#{1,6})\s+/.exec(first)
  if (heading) return `heading${heading[1].length}` as BlockKind
  if (/^\s*```/.test(first)) return 'code'
  if (/^\s{0,3}>/.test(first)) return 'blockquote'
  if (/^\s*[-*+]\s+/.test(first) || /^\s*\d+[.)]\s+/.test(first)) return 'list'
  return 'paragraph'
}

/** Whitespace-collapsed form used only for equality matching. */
export function normalizePlain(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}
