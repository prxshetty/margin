import { create } from 'zustand'
import {
  type DecisionMap,
  type DiffHunk,
  type ReviewCounts,
  type ReviewState,
  browserReviewStorage,
  clearPersistedReview,
  persistReview,
  toPersistedReview,
} from '../lib/diffReview'

interface ReviewStore {
  /** The review shown by the panel, keyed by workspace + file + base hash. */
  activeKey: string | null
  reviews: Record<string, ReviewState>
  /** In-memory badge: the last review that was fully written, for a "Reviewed" chip. */
  lastReviewed: { key: string; counts: ReviewCounts } | null
  openReview: (review: ReviewState) => void
  updateReview: (key: string, patch: { hunks?: DiffHunk[]; decisions?: DecisionMap }) => void
  closeReview: (key: string) => void
  discardReviewForPath: (filePath: string) => void
  markReviewed: (key: string, counts: ReviewCounts) => void
}

function save(review: ReviewState) {
  const storage = browserReviewStorage()
  if (storage) persistReview(storage, toPersistedReview(review))
}

export const useReviewStore = create<ReviewStore>((set, get) => ({
  activeKey: null,
  reviews: {},
  lastReviewed: null,
  openReview: (review) => {
    save(review)
    set((state) => ({
      reviews: { ...state.reviews, [review.key]: review },
      activeKey: review.key,
    }))
  },
  updateReview: (key, patch) => {
    const current = get().reviews[key]
    if (!current) return
    const next = { ...current, ...patch }
    save(next)
    set((state) => ({ reviews: { ...state.reviews, [key]: next } }))
  },
  closeReview: (key) => {
    const storage = browserReviewStorage()
    if (storage) clearPersistedReview(storage, key)
    set((state) => {
      const reviews = { ...state.reviews }
      delete reviews[key]
      return { reviews, activeKey: state.activeKey === key ? null : state.activeKey }
    })
  },
  discardReviewForPath: (filePath) => {
    const storage = browserReviewStorage()
    const reviews = { ...get().reviews }
    let activeKey = get().activeKey
    for (const [key, review] of Object.entries(reviews)) {
      if (review.filePath !== filePath) continue
      if (storage) clearPersistedReview(storage, key)
      delete reviews[key]
      if (activeKey === key) activeKey = null
    }
    set({ reviews, activeKey })
  },
  markReviewed: (key, counts) => set({ lastReviewed: { key, counts } }),
}))
