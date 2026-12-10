/**
 * Builds ProseMirror decorations for Git/AI review on the LIVE editor
 * document: added words marked inline, removed paragraphs shown as
 * non-document ghost widgets, and Accept/Reject actions per hunk.
 *
 * Ghosts are widget decorations, never document content: they cannot be
 * edited, selected into, or serialized by getMarkdown().
 *
 * State model stays paragraph/hunk-based (line hunks from diffReview);
 * word ranges are ephemeral presentation recomputed from the live doc.
 */

import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import {
  type ReviewState,
  decisionFor,
} from './diffReview'
import { diffSequences } from './sequence'
import { wordDiff, type CharRange } from './wordDiff'
import { blockKind, normalizePlain, plainBlockText, splitParas, type BlockKind } from './markdownPlain'

export interface ReviewDecorationHandlers {
  onDecide: (hunkId: string, decision: 'accepted' | 'rejected') => void
}

interface CurrentBlock {
  pos: number
  endPos: number
  text: string
  /** PM position of each char in `text` (separators map to their boundary). */
  charPos: number[]
}

interface BaselinePara {
  src: string
  plain: string
  kind: BlockKind
}

function collectBlock(node: PMNode, pos: number): CurrentBlock {
  const out = { text: '', charPos: [] as number[] }
  const walk = (n: PMNode, p: number) => {
    if (n.isText) {
      const t = n.text ?? ''
      for (let i = 0; i < t.length; i++) {
        out.text += t[i]
        out.charPos.push(p + i)
      }
      return
    }
    if (n.type.name === 'hardBreak') {
      out.text += ' '
      out.charPos.push(p)
      return
    }
    let first = true
    n.forEach((child, off) => {
      const cp = p + 1 + off
      if (!first && child.isBlock) {
        out.text += '\n'
        out.charPos.push(cp)
      }
      first = false
      walk(child, cp)
    })
  }
  walk(node, pos)
  return { pos, endPos: pos + node.nodeSize, text: out.text, charPos: out.charPos }
}

function collectBlocks(doc: PMNode): CurrentBlock[] {
  const blocks: CurrentBlock[] = []
  doc.forEach((node, pos) => {
    blocks.push(collectBlock(node, pos))
  })
  return blocks
}

function appendSpannedText(parent: HTMLElement, text: string, ranges: CharRange[], className: string) {
  let cursor = 0
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  for (const range of sorted) {
    const start = Math.max(cursor, Math.min(range.start, text.length))
    const end = Math.max(start, Math.min(range.end, text.length))
    if (start > cursor) parent.appendChild(document.createTextNode(text.slice(cursor, start)))
    if (end > start) {
      const span = document.createElement('span')
      span.className = className
      span.textContent = text.slice(start, end)
      parent.appendChild(span)
    }
    cursor = end
  }
  if (cursor < text.length) parent.appendChild(document.createTextNode(text.slice(cursor)))
}

function ghostElement(para: BaselinePara, removedRanges: CharRange[]): HTMLElement {
  const root = document.createElement('div')
  root.className = 'review-ghost'
  root.setAttribute('contenteditable', 'false')
  root.setAttribute('aria-hidden', 'true')

  const lines = para.plain.split('\n')
  let lineOffset = 0
  const lineRanges = (lineStart: number, lineEnd: number) => removedRanges
    .filter((r) => r.start < lineEnd && r.end > lineStart)
    .map((r) => ({ start: Math.max(0, r.start - lineStart), end: Math.min(lineEnd - lineStart, r.end - lineStart) }))

  const makeLine = (tag: string, text: string, offset: number) => {
    const el = document.createElement(tag)
    appendSpannedText(el, text, lineRanges(offset, offset + text.length), 'review-word-del')
    return el
  }

  if (para.kind.startsWith('heading')) {
    const level = para.kind.slice('heading'.length)
    lines.forEach((line, i) => root.appendChild(makeLine(`h${level}`, line, lineOffset + i)))
    // lineOffset accounting below handles multi-line; headings are single-line in practice
  } else if (para.kind === 'list') {
    const ul = document.createElement('ul')
    lines.forEach((line) => {
      ul.appendChild(makeLine('li', line, lineOffset))
      lineOffset += line.length + 1
    })
    root.appendChild(ul)
  } else if (para.kind === 'blockquote') {
    const bq = document.createElement('blockquote')
    lines.forEach((line) => {
      bq.appendChild(makeLine('p', line, lineOffset))
      lineOffset += line.length + 1
    })
    root.appendChild(bq)
  } else if (para.kind === 'code') {
    const pre = document.createElement('pre')
    appendSpannedText(pre, para.plain, removedRanges, 'review-word-del')
    root.appendChild(pre)
  } else {
    lines.forEach((line) => {
      root.appendChild(makeLine('p', line, lineOffset))
      lineOffset += line.length + 1
    })
  }
  return root
}

const SVG_CHECK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="M20 6 9 17l-5-5"></path></svg>'
const SVG_X = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>'

function actionElement(hunkId: string, handlers: ReviewDecorationHandlers): HTMLElement {
  const root = document.createElement('div')
  root.className = 'dv-actions review-actions'

  const accept = document.createElement('button')
  accept.type = 'button'
  accept.className = 'dv-btn dv-btn-accept'
  accept.setAttribute('aria-label', `Accept changes (${hunkId})`)
  accept.innerHTML = `${SVG_CHECK}<span>Accept</span>`
  accept.addEventListener('mousedown', (e) => e.preventDefault())
  accept.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    handlers.onDecide(hunkId, 'accepted')
  })

  const reject = document.createElement('button')
  reject.type = 'button'
  reject.className = 'dv-btn dv-btn-reject'
  reject.setAttribute('aria-label', `Reject changes (${hunkId})`)
  reject.innerHTML = `${SVG_X}<span>Reject</span>`
  reject.addEventListener('mousedown', (e) => e.preventDefault())
  reject.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    handlers.onDecide(hunkId, 'rejected')
  })

  root.appendChild(accept)
  root.appendChild(reject)
  return root
}

export function buildReviewDecorations(
  doc: PMNode,
  review: ReviewState,
  handlers: ReviewDecorationHandlers
): DecorationSet {
  const decorations: Decoration[] = []
  const currentBlocks = collectBlocks(doc)
  const baselineParas: BaselinePara[] = splitParas(review.baseContent).map((src) => ({
    src,
    plain: plainBlockText(src),
    kind: blockKind(src),
  }))

  // Trim equal prefix/suffix blocks so the LCS only sees the changed middle.
  const baseNorm = baselineParas.map((p) => normalizePlain(p.plain))
  const curNorm = currentBlocks.map((b) => normalizePlain(b.text))
  let prefix = 0
  while (
    prefix < baseNorm.length && prefix < curNorm.length
    && baseNorm[prefix] === curNorm[prefix]
  ) prefix++
  let baseEnd = baseNorm.length
  let curEnd = curNorm.length
  while (
    baseEnd > prefix && curEnd > prefix
    && baseNorm[baseEnd - 1] === curNorm[curEnd - 1]
  ) {
    baseEnd--
    curEnd--
  }

  const baseMid = baselineParas.slice(prefix, baseEnd)
  const curMid = currentBlocks.slice(prefix, curEnd)
  if (baseMid.length === 0 && curMid.length === 0) {
    return DecorationSet.empty
  }

  const ops = diffSequences(
    baseMid.map((p) => normalizePlain(p.plain)),
    curMid.map((b) => normalizePlain(b.text))
  )

  let groupIdx = 0
  const pushGhost = (para: BaselinePara, atPos: number, removedRanges: CharRange[]) => {
    if (!para.plain.trim()) return
    const el = ghostElement(para, removedRanges)
    decorations.push(Decoration.widget(atPos, el, { side: -1, ignoreSelection: true }))
  }

  for (const op of ops) {
    if (op.tag === 'equal') continue
    const groupBase = baselineParas.slice(prefix + op.i1, prefix + op.i2)
    const groupCur = currentBlocks.slice(prefix + op.j1, prefix + op.j2)
    const hunk = review.hunks[groupIdx]
    groupIdx++

    const decision = hunk ? decisionFor(review.decisions, hunk.id) : 'pending'
    if (hunk && decision !== 'pending') continue

    const pairCount = Math.min(groupBase.length, groupCur.length)
    for (let k = 0; k < pairCount; k++) {
      const bp = groupBase[k]
      const cb = groupCur[k]
      if (normalizePlain(bp.plain) === normalizePlain(cb.text)) continue
      const wd = wordDiff(bp.plain, cb.text)
      pushGhost(bp, cb.pos, wd.removed)
      decorations.push(Decoration.node(cb.pos, cb.endPos, { class: 'review-add-block' }))
      for (const range of wd.added) {
        const from = cb.charPos[range.start]
        const toChar = cb.charPos[range.end - 1]
        if (from === undefined || toChar === undefined) continue
        decorations.push(Decoration.inline(from, toChar + 1, { class: 'review-add-word' }))
      }
    }

    // Extra current blocks (pure insertions): whole-block tint + word marks.
    for (let k = pairCount; k < groupCur.length; k++) {
      const cb = groupCur[k]
      decorations.push(Decoration.node(cb.pos, cb.endPos, { class: 'review-add-block' }))
      const wd = wordDiff('', cb.text)
      for (const range of wd.added) {
        const from = cb.charPos[range.start]
        const toChar = cb.charPos[range.end - 1]
        if (from === undefined || toChar === undefined) continue
        decorations.push(Decoration.inline(from, toChar + 1, { class: 'review-add-word' }))
      }
    }

    // Extra baseline paragraphs (pure deletions): ghosts at the next block.
    const anchorPos = groupCur.length > 0
      ? groupCur[groupCur.length - 1].endPos
      : (currentBlocks[prefix + op.j1]?.pos ?? doc.content.size)
    for (let k = pairCount; k < groupBase.length; k++) {
      pushGhost(groupBase[k], anchorPos, [])
    }

    if (hunk) {
      const actionPos = groupCur.length > 0 ? groupCur[groupCur.length - 1].endPos : anchorPos
      decorations.push(
        Decoration.widget(actionPos, actionElement(hunk.id, handlers), { side: 1, ignoreSelection: true })
      )
    }
  }

  return DecorationSet.create(doc, decorations)
}
