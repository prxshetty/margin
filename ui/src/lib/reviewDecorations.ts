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
  onDecide: (hunkId: string, decision: 'accepted' | 'rejected') => Promise<void> | void
  /** Fallback when no stored hunk matches the group yet (e.g. the paragraph
   *  was just edited): resolve the hunk after refreshing from the live doc. */
  onDecideGroup?: (groupKey: string, decision: 'accepted' | 'rejected') => Promise<void> | void
}

/** Find a hunk by normalized plain text of its current or base lines. */
export function findHunkIdByGroupKey(review: ReviewState, groupKey: string): string | undefined {
  const norm = normalizePlain(groupKey)
  const plainOfLines = (lines: string[]) => normalizePlain(plainBlockText(lines.join('\n')))
  return review.hunks.find((h) =>
    plainOfLines(h.currentLines) === norm || plainOfLines(h.baseLines) === norm
  )?.id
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

function actionElement(hunkIds: string[], groupKeys: string[], handlers: ReviewDecorationHandlers): HTMLElement {
  const root = document.createElement('div')
  root.className = 'dv-actions review-actions'
  root.setAttribute('contenteditable', 'false')
  root.setAttribute('draggable', 'false')

  const decideAll = async (decision: 'accepted' | 'rejected') => {
    for (const hunkId of hunkIds) {
      await handlers.onDecide(hunkId, decision)
    }
    if (handlers.onDecideGroup) {
      for (const groupKey of groupKeys) {
        await handlers.onDecideGroup(groupKey, decision)
      }
    }
  }

  const accept = document.createElement('button')
  accept.type = 'button'
  accept.className = 'dv-btn dv-btn-accept'
  accept.setAttribute('aria-label', hunkIds.length > 0 ? `Accept changes (${hunkIds.join(', ')})` : 'Accept changes')
  accept.title = 'Accept changes'
  accept.innerHTML = SVG_CHECK
  accept.addEventListener('mousedown', (e) => e.preventDefault())
  accept.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void decideAll('accepted')
  })

  const reject = document.createElement('button')
  reject.type = 'button'
  reject.className = 'dv-btn dv-btn-reject'
  reject.setAttribute('aria-label', hunkIds.length > 0 ? `Reject changes (${hunkIds.join(', ')})` : 'Reject changes')
  reject.title = 'Reject changes'
  reject.innerHTML = SVG_X
  reject.addEventListener('mousedown', (e) => e.preventDefault())
  reject.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void decideAll('rejected')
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

  const pushGhost = (para: BaselinePara, atPos: number, removedRanges: CharRange[]) => {
    if (!para.plain.trim()) return
    const el = ghostElement(para, removedRanges)
    decorations.push(Decoration.widget(atPos, el, { side: -1, ignoreSelection: true }))
  }

  // Match line-based hunks to blocks by content (groups and hunks do not
  // align 1:1 — e.g. two line-hunks inside one paragraph block). Decisions
  // are honored per block, never by skipping a whole group.
  const usedHunks = new Set<string>()
  const plainOfLines = (lines: string[]) => normalizePlain(plainBlockText(lines.join('\n')))
  const findHunkForCurrent = (blockNorm: string) =>
    review.hunks.find((h) =>
      !usedHunks.has(h.id)
      && (plainOfLines(h.currentLines) === blockNorm
        || h.currentLines.some((l) => normalizePlain(plainBlockText(l)) === blockNorm))
    )
  const findHunkForBase = (paraNorm: string) =>
    review.hunks.find((h) =>
      !usedHunks.has(h.id)
      && (plainOfLines(h.baseLines) === paraNorm
        || h.baseLines.some((l) => normalizePlain(plainBlockText(l)) === paraNorm))
    )
  const isPending = (hunkId: string) => decisionFor(review.decisions, hunkId) === 'pending'

  // Several hunks can land on the same paragraph (e.g. a heading deletion
  // attaching to the following block). Merge their actions into ONE widget
  // per host position so decisions never render as duplicate pairs.
  const actionsByHost = new Map<string, { pos: number; inline: boolean; hunkIds: string[]; groupKeys: string[] }>()
  const queueAction = (pos: number, inline: boolean, hunkId: string) => {
    const key = `${pos}:${inline ? 'i' : 'b'}`
    const entry = actionsByHost.get(key)
    if (entry) {
      if (!entry.hunkIds.includes(hunkId)) entry.hunkIds.push(hunkId)
    } else {
      actionsByHost.set(key, { pos, inline, hunkIds: [hunkId], groupKeys: [] })
    }
  }
  const queueGroupAction = (pos: number, inline: boolean, groupKey: string) => {
    const key = `${pos}:${inline ? 'i' : 'b'}`
    const entry = actionsByHost.get(key)
    if (entry) {
      if (!entry.groupKeys.includes(groupKey)) entry.groupKeys.push(groupKey)
    } else {
      actionsByHost.set(key, { pos, inline, hunkIds: [], groupKeys: [groupKey] })
    }
  }

  for (const op of ops) {
    if (op.tag === 'equal') continue
    const groupBase = baselineParas.slice(prefix + op.i1, prefix + op.i2)
    const groupCur = currentBlocks.slice(prefix + op.j1, prefix + op.j2)
    const groupHunkIds: string[] = []

    const addWordMarks = (cb: CurrentBlock, wd: ReturnType<typeof wordDiff>) => {
      for (const range of wd.added) {
        const from = cb.charPos[range.start]
        const toChar = cb.charPos[range.end - 1]
        if (from === undefined || toChar === undefined) continue
        decorations.push(Decoration.inline(from, toChar + 1, { class: 'review-add-word' }))
      }
    }

    let groupDecorated = false
    const textEndOf = (cb: CurrentBlock) =>
      cb.charPos.length > 0 ? cb.charPos[cb.charPos.length - 1] + 1 : cb.pos + 1

    const pairCount = Math.min(groupBase.length, groupCur.length)
    for (let k = 0; k < pairCount; k++) {
      const bp = groupBase[k]
      const cb = groupCur[k]
      if (normalizePlain(bp.plain) === normalizePlain(cb.text)) continue
      const hunk = findHunkForCurrent(normalizePlain(cb.text)) ?? findHunkForBase(normalizePlain(bp.plain))
      if (hunk) {
        usedHunks.add(hunk.id)
        if (!isPending(hunk.id)) continue
        groupHunkIds.push(hunk.id)
      }
      const wd = wordDiff(bp.plain, cb.text)
      groupDecorated = true
      pushGhost(bp, cb.pos, wd.removed)
      addWordMarks(cb, wd)
      // Per-block action: matched hunks decide directly; unmatched blocks
      // (just-edited paragraphs) resolve their hunk at click time.
      if (hunk) queueAction(textEndOf(cb), true, hunk.id)
      else queueGroupAction(textEndOf(cb), true, normalizePlain(cb.text))
    }

    // Extra current blocks (pure insertions): word marks only.
    for (let k = pairCount; k < groupCur.length; k++) {
      const cb = groupCur[k]
      const hunk = findHunkForCurrent(normalizePlain(cb.text))
      if (hunk) {
        usedHunks.add(hunk.id)
        if (!isPending(hunk.id)) continue
        groupHunkIds.push(hunk.id)
      }
      groupDecorated = true
      addWordMarks(cb, wordDiff('', cb.text))
      if (hunk) queueAction(textEndOf(cb), true, hunk.id)
      else queueGroupAction(textEndOf(cb), true, normalizePlain(cb.text))
    }

    // Extra baseline paragraphs (pure deletions): ghosts at the group end.
    const anchorPos = groupCur.length > 0
      ? groupCur[groupCur.length - 1].endPos
      : (currentBlocks[prefix + op.j1]?.pos ?? doc.content.size)
    for (let k = pairCount; k < groupBase.length; k++) {
      const hunk = findHunkForBase(normalizePlain(groupBase[k].plain))
      if (hunk) {
        usedHunks.add(hunk.id)
        if (!isPending(hunk.id)) continue
        groupHunkIds.push(hunk.id)
      }
      groupDecorated = true
      pushGhost(groupBase[k], anchorPos, [])
    }

    // Queue one merged inline action widget per host position. Groups whose
    // hunks could not be matched (typically: the paragraph was just edited,
    // so its text no longer matches any stored hunk) still get a widget,
    // resolved against the refreshed hunks at click time.
    if (groupDecorated && groupHunkIds.length === 0) {
      const groupKey = groupCur.length > 0
        ? normalizePlain(groupCur[0].text)
        : normalizePlain(groupBase[0]?.plain ?? '')
      if (groupKey) {
        groupHunkIds.push(`group:${groupKey}`)
      }
    }
    if (groupHunkIds.length > 0) {
      const lastCur = groupCur[groupCur.length - 1]
      const prevBlock = currentBlocks[prefix + op.j1 - 1]
      const host = lastCur ?? prevBlock
      if (host) {
        const textEnd = host.charPos.length > 0
          ? host.charPos[host.charPos.length - 1] + 1
          : host.pos + 1
        for (const hunkId of groupHunkIds) {
          if (hunkId.startsWith('group:')) queueGroupAction(textEnd, true, hunkId.slice('group:'.length))
          else queueAction(textEnd, true, hunkId)
        }
      } else {
        for (const hunkId of groupHunkIds) {
          if (hunkId.startsWith('group:')) queueGroupAction(anchorPos, false, hunkId.slice('group:'.length))
          else queueAction(anchorPos, false, hunkId)
        }
      }
    }
  }

  for (const entry of actionsByHost.values()) {
    decorations.push(
      Decoration.widget(entry.pos, actionElement(entry.hunkIds, entry.groupKeys, handlers), {
        side: entry.inline ? 1 : -1,
        inline: entry.inline,
        ignoreSelection: true,
      })
    )
  }

  return DecorationSet.create(doc, decorations)
}
