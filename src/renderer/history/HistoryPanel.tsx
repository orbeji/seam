// SPDX-License-Identifier: MIT

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type UIEvent as ReactUIEvent
} from 'react'
import { useTranslation } from 'react-i18next'
import type {
  CommitChanges,
  CommitFileChange,
  CommitFileStatus,
  GitOperation,
  HistoryCommit,
  HistoryRef,
  RepositoryHistory
} from '../../shared/git'
import { splitPath } from '../paths'
import { followResizeDrag } from '../resize-drag'
import { isSecondaryPress } from '../secondary-click'
import { canCherryPick, checkoutTarget, mergeSources, type CheckoutTarget } from './checkout'
import { layoutGraph, type GraphColor, type GraphEdge, type GraphRow } from './graph'

/** What the history panel is doing: reading, showing, or explaining a failure. */
export type HistoryView =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: RepositoryHistory }
  | { readonly state: 'error'; readonly message: string }

/** What the history panel moved to, for the window's notification. */
export interface HistoryCheckout {
  readonly shortId: string
  /** The local branch checked out, or null when HEAD was left detached. */
  readonly branch: string | null
}

interface HistoryPanelProps {
  readonly repo: string
  readonly view: HistoryView
  /** The commit whose files are open, highlighted in the graph. */
  readonly selectedOid: string | null
  /** Selects a commit, or clears the selection when null. */
  readonly onSelect: (commit: HistoryCommit | null) => void
  /** Tells the window a commit or branch was checked out, so it refreshes. */
  readonly onCheckedOut: (result: HistoryCheckout) => void
  /** Whether the panel fills the window instead of sitting beside the sidebar. */
  readonly expanded: boolean
  /** Switches between the full-width graph and the sidebar split. */
  readonly onToggleExpanded: () => void
  /** Whether the next page of commits is being read. */
  readonly loadingMore: boolean
  /** Reads the next page when the list reaches its end. */
  readonly onLoadMore: () => void
  /** Replays one commit from another branch on top of the current one. */
  readonly onCherryPick: (commit: HistoryCommit) => void
  /** Opens the merge dialog with a branch from this commit already picked. */
  readonly onMerge: (source: string) => void
}

/** The commit context menu and the actions it offers. */
interface CommitMenu {
  readonly commit: HistoryCommit
  readonly x: number
  readonly y: number
  /** Whether the commit sits outside the current branch. */
  readonly cherryPick: boolean
  /** Branches on the commit that can be merged into the current one. */
  readonly sources: readonly string[]
  /** The checked-out branch the merge would land on. */
  readonly target: string
}

/** What the checkout confirmation needs to know about the picked commit. */
interface CheckoutPrompt {
  readonly commit: HistoryCommit
  /** The branch or detached commit the double click would move to. */
  readonly target: Exclude<CheckoutTarget, { readonly kind: 'current' }>
  /** The branch HEAD is on when the prompt opened, or null when detached. */
  readonly branch: string | null
  /** The operation Git has in progress, which blocks the checkout. */
  readonly operation: GitOperation | null
  /** Whether the working tree has staged, unstaged or untracked changes. */
  readonly dirty: boolean
}

const GUTTER_PADDING = 8
const ROW_HEIGHT = 28
/** The distance between lanes. Resizing the column only reveals or hides them. */
const LANE_WIDTH = 16
/** How many lanes the sidebar shows before the user drags the graph wider. */
const DEFAULT_VISIBLE_LANES = 3
/** The narrowest the graph column can be dragged. */
const MIN_GRAPH_WIDTH = 16
/** The width the graph assumes before the list has been measured. */
const INITIAL_GRAPH_WIDTH = 720
/** Room the commit's own columns keep beside the graph. */
const MIN_TEXT_WIDTH = 140

const GRAPH_COLORS = [
  'var(--graph-0)',
  'var(--graph-1)',
  'var(--graph-2)',
  'var(--graph-3)',
  'var(--graph-4)',
  'var(--graph-5)',
  'var(--graph-6)',
  'var(--graph-7)'
] as const

/** The narrower fonts make a ref name roughly this wide per character. */
const REF_CHAR_WIDTH = 6.1
/** The pill's horizontal padding and border. */
const REF_PILL_CHROME = 14
/** The gap between the node and the first pill, and between pills. */
const REF_PILL_GAP = 4
/** The tag or sync icon and the space it keeps from its name. */
const REF_ICON_WIDTH = 12

/** The letter a terminal shows for each kind of change. */
const STATUS_LETTER: Record<CommitFileStatus, string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  'type-changed': 'T',
  unmerged: 'U',
  unknown: '?'
}

function colorOf(color: GraphColor): string {
  if (color === 'main') return 'var(--graph-main)'
  if (color === 'develop') return 'var(--graph-develop)'
  return GRAPH_COLORS[color % GRAPH_COLORS.length] ?? 'var(--accent)'
}

/** How wide the graph is when every lane is drawn at its fixed spacing. */
function naturalGraphWidth(lanes: number): number {
  return GUTTER_PADDING * 2 + Math.max(0, lanes - 1) * LANE_WIDTH
}

function laneX(lane: number): number {
  return GUTTER_PADDING + lane * LANE_WIDTH
}

/** An estimate wide enough to lay out a commit's ref pills before it renders. */
function refsPillWidth(refs: readonly HistoryRef[]): number {
  if (refs.length === 0) return 0
  const pills = refs.reduce((total, reference) => {
    const icon =
      reference.kind === 'tag' || (reference.remotes !== undefined && reference.remotes.length > 0)
        ? REF_ICON_WIDTH
        : 0
    return total + REF_PILL_CHROME + reference.name.length * REF_CHAR_WIDTH + icon
  }, 0)
  return pills + (refs.length - 1) * REF_PILL_GAP
}

/** How far a line runs sideways before it turns, in pixels. */
const EDGE_BEND = 10
/** From how many lanes apart a line is routed with a horizontal run. */
const EDGE_SHELF_LANES = 4

/**
 * A line that crosses many lanes has almost no vertical room to fall in, so a
 * smooth diagonal ends up nearly flat. A flat two-pixel stroke covers a single
 * row at full strength with faint rows beside it, which reads as a thinner line
 * than the vertical lanes. Such a line is routed as a short bend, a horizontal
 * run and a second bend instead, and the run sits on a whole pixel so it keeps
 * the same weight as a vertical lane all the way across.
 */
function longEdgePath(x1: number, x2: number, y1: number, y2: number): string {
  const direction = Math.sign(x2 - x1)
  const shelf = Math.round((y1 + y2) / 2)
  const bend = Math.min(EDGE_BEND, Math.abs(x2 - x1) / 2)
  return (
    `M ${x1} ${y1} C ${x1} ${y1 + (shelf - y1) * 0.55} ${
      x1 + direction * bend * 0.5
    } ${shelf} ${x1 + direction * bend} ${shelf} ` +
    `L ${x2 - direction * bend} ${shelf} C ${x2 - direction * bend * 0.5} ${shelf} ${x2} ${
      y2 - (y2 - shelf) * 0.55
    } ${x2} ${y2}`
  )
}

/** The path of one edge, curving smoothly when it moves sideways between rows. */
function edgePath(edge: GraphEdge, height: number, center: number): string {
  const x1 = laneX(edge.from)
  const x2 = laneX(edge.to)
  if (x1 === x2) {
    const y1 = edge.side === 'bottom' ? center : 0
    const y2 = edge.side === 'top' ? center : height
    return `M ${x1} ${y1} L ${x2} ${y2}`
  }

  const dx = x2 - x1
  const far = Math.abs(dx) >= LANE_WIDTH * EDGE_SHELF_LANES
  if (far) {
    if (edge.side === 'through') return longEdgePath(x1, x2, 0, height)
    if (edge.side === 'top') return longEdgePath(x1, x2, 0, center)
    return longEdgePath(x1, x2, center, height)
  }

  if (edge.side === 'through') {
    return `M ${x1} 0 C ${x1} ${height * 0.35} ${x2} ${height * 0.65} ${x2} ${height}`
  }
  if (edge.side === 'top') {
    // Coming from a lane above, the line starts straight down and reaches the
    // node at an angle, so a branch is seen joining the node instead of bending
    // into a vertical stub right above it. The handle that sets the angle is
    // capped by the row height, so a nearby lane still draws a short, even
    // diagonal instead of a flat shelf.
    const reach = Math.min(Math.abs(dx) * 0.25, center * 0.2)
    return `M ${x1} 0 C ${x1} ${center * 0.3} ${x2 - Math.sign(dx) * reach} ${
      center * 0.8
    } ${x2} ${center}`
  }
  // Leaving a node, the line takes its angle straight away and settles vertical
  // at the lane below. As above, the sideways handle stays proportional to the
  // row height so a nearby lane does not flatten the line against the node.
  const dy = height - center
  const reach = Math.min(Math.abs(dx) * 0.25, dy * 0.2)
  return `M ${x1} ${center} C ${x1 + Math.sign(dx) * reach} ${center + dy * 0.2} ${
    x2
  } ${center + dy * 0.7} ${x2} ${height}`
}

/**
 * Draws one commit's lines, node and ref pills at a fixed lane spacing. The
 * cell is as wide as the column, so narrowing the column only hides the
 * rightmost lanes and pills instead of redrawing the graph at a different
 * spacing.
 */
function GraphCell({
  row,
  lanes,
  refs
}: {
  readonly row: GraphRow
  readonly lanes: number
  readonly refs: readonly HistoryRef[]
}) {
  const width = naturalGraphWidth(lanes)
  const color = colorOf(row.color)
  const cell = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(ROW_HEIGHT)

  useLayoutEffect(() => {
    const element = cell.current
    if (element === null) return
    const measure = (): void => {
      const next = element.getBoundingClientRect().height
      if (next > 0) setHeight((current) => (Math.abs(current - next) < 0.5 ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const center = height / 2

  return (
    <div ref={cell} className="history__graph">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        {row.edges.map((edge, index) => (
          <path
            key={`${edge.side}-${edge.from}-${edge.to}-${index}`}
            d={edgePath(edge, height, center)}
            fill="none"
            stroke={colorOf(edge.color)}
            strokeWidth={2}
            strokeLinecap="round"
          />
        ))}
        <circle cx={laneX(row.lane)} cy={center} r={4} fill={color} />
      </svg>
      {refs.length > 0 && (
        <span
          className="history__node-refs"
          style={{ left: `${laneX(row.lane) + 8}px` }}
          title={refs.map((reference) => reference.name).join(', ')}
          data-testid="history-node-refs"
        >
          {refs.map((reference) => (
            <HistoryRefChip
              key={`${reference.kind}:${reference.name}`}
              reference={reference}
              laneColor={row.color}
            />
          ))}
        </span>
      )}
    </div>
  )
}

/** A short date and time in the interface language, from Git's ISO date. */
function formatDate(iso: string, language: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  try {
    return new Intl.DateTimeFormat(language, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date)
  } catch {
    return iso
  }
}

/**
 * A date short enough for the row's own column: the year is only spelled out
 * for commits outside the current one. The full date stays on hover.
 */
function formatShortDate(iso: string, language: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const sameYear = date.getFullYear() === new Date().getFullYear()
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric'
  }
  try {
    return new Intl.DateTimeFormat(language, options).format(date)
  } catch {
    return iso
  }
}

/** The tag or branch pill attached to a commit, with its full name on hover. */
function HistoryRefChip({
  reference,
  laneColor
}: {
  readonly reference: HistoryRef
  /** The colour of the lane the commit sits in, for a branch's own pill. */
  readonly laneColor?: GraphColor
}) {
  const { t } = useTranslation()
  const synced = reference.remotes !== undefined && reference.remotes.length > 0
  const syncedNames = reference.remotes?.join(', ') ?? ''
  const title =
    reference.kind === 'tag'
      ? t('history.tagTitle', { name: reference.name })
      : reference.kind === 'remote'
        ? t('history.remoteTitle', { name: reference.name })
        : synced
          ? t(reference.kind === 'head' ? 'history.syncedHeadTitle' : 'history.syncedBranchTitle', {
              name: reference.name,
              remote: syncedNames
            })
          : reference.kind === 'head'
            ? t('history.headTitle', { name: reference.name })
            : t('history.branchTitle', { name: reference.name })

  // A branch wears the colour of the lane it is drawn in, so the pill and its
  // line read as the same branch. Tags keep their own accent.
  const lane = laneColor === undefined || reference.kind === 'tag' ? null : colorOf(laneColor)

  return (
    <span
      className={
        lane === null
          ? `history__ref history__ref--${reference.kind}`
          : `history__ref history__ref--${reference.kind} history__ref--lane`
      }
      title={title}
      style={lane === null ? undefined : ({ '--ref-lane': lane } as CSSProperties)}
    >
      {reference.kind === 'tag' && (
        <svg
          width="9"
          height="9"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M1.5 1.5h4l3 3-4 4-3-3z" />
          <circle cx="3.2" cy="3.2" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      )}
      {synced && (
        <svg
          className="history__ref-sync"
          width="9"
          height="9"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8.4 4.1A3.5 3.5 0 0 0 2.2 2.4" />
          <path d="M1.6 5.9a3.5 3.5 0 0 0 6.2 1.7" />
          <path d="M8.5 1.8v2.2H6.3M1.5 8.2V6h2.2" />
        </svg>
      )}
      {reference.name}
    </span>
  )
}

/** One file the selected commit changed, as a button that opens its diff. */
export function CommitFileRow({
  file,
  active,
  onSelect
}: {
  readonly file: CommitFileChange
  readonly active: boolean
  readonly onSelect: () => void
}) {
  const { t } = useTranslation()
  const { name, dir } = splitPath(file.path)
  const status = t(`history.status.${file.status}`)
  return (
    <button
      type="button"
      className={active ? 'history__file history__file--active' : 'history__file'}
      data-testid="history-file"
      aria-label={`${status}: ${file.path}`}
      title={
        file.previousPath === null
          ? file.path
          : t('history.renamedFrom', { path: file.previousPath })
      }
      onClick={onSelect}
    >
      <span
        className={`history__status history__status--${file.status}`}
        title={status}
        aria-label={status}
      >
        {STATUS_LETTER[file.status]}
      </span>
      <span className="history__file-text">
        <span className="history__file-name">{name}</span>
        {dir !== '' && <span className="history__file-dir">{dir}</span>}
        {file.previousPath !== null && (
          <span className="history__file-note">
            {t('history.renamedFrom', { path: file.previousPath })}
          </span>
        )}
      </span>
    </button>
  )
}

/**
 * The changed files of the selected commit, shown in the file sidebar while a
 * commit is open. The diff itself lives in the work area, next to the panel.
 */
export function CommitFilesPanel({
  commit,
  changes,
  selectedPath,
  onSelect
}: {
  readonly commit: HistoryCommit
  readonly changes: {
    readonly data: CommitChanges | null
    readonly error: string | null
  } | null
  readonly selectedPath: string | null
  readonly onSelect: (path: string) => void
}) {
  const { t, i18n } = useTranslation()
  const files = changes?.data?.files ?? []

  return (
    <div className="commit-files">
      <div className="commit-files__commit">
        <div className="commit-files__id-row">
          <code className="history__id">{commit.shortId}</code>
          <time className="history__date" dateTime={commit.authorDate}>
            {formatDate(commit.authorDate, i18n.language)}
          </time>
        </div>
        <p className="commit-files__subject" title={commit.subject}>
          {commit.subject === '' ? t('history.noSubject') : commit.subject}
        </p>
        <div className="commit-files__meta">
          <span className="history__author" title={commit.authorEmail}>
            {commit.authorName}
          </span>
          {commit.refs.length > 0 && (
            <span className="history__refs commit-files__refs">
              {commit.refs.map((reference) => (
                <HistoryRefChip key={`${reference.kind}:${reference.name}`} reference={reference} />
              ))}
            </span>
          )}
        </div>
      </div>

      {changes === null ? (
        <p className="commit-files__note">{t('history.filesLoading')}</p>
      ) : changes.error !== null ? (
        <p className="commit-files__note commit-files__note--error" role="alert">
          {changes.error}
        </p>
      ) : files.length === 0 ? (
        <p className="commit-files__note">{t('history.filesEmpty')}</p>
      ) : (
        <div className="commit-files__list">
          {files.map((file) => (
            <CommitFileRow
              key={file.path}
              file={file}
              active={file.path === selectedPath}
              onSelect={() => onSelect(file.path)}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * The persistent commit graph. It stays beside the file sidebar, so the history
 * is browsable while the working tree is being committed. A single click opens
 * a commit's files; a double click offers to check it out.
 */
export function HistoryPanel({
  repo,
  view,
  selectedOid,
  onSelect,
  onCheckedOut,
  expanded,
  onToggleExpanded,
  loadingMore,
  onLoadMore,
  onCherryPick,
  onMerge
}: HistoryPanelProps) {
  const { t, i18n } = useTranslation()
  const [menu, setMenu] = useState<CommitMenu | null>(null)
  const [checkoutPrompt, setCheckoutPrompt] = useState<CheckoutPrompt | null>(null)
  const [checkoutBusy, setCheckoutBusy] = useState(false)
  const [checkoutError, setCheckoutError] = useState<string | null>(null)
  // A short note in the panel's header, such as "already at this commit".
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null)
  // Discards a status read whose prompt the user closed before it arrived.
  const checkoutRequest = useRef(0)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || checkoutBusy || checkoutPrompt === null) return
      checkoutRequest.current += 1
      setCheckoutPrompt(null)
      setCheckoutError(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [checkoutPrompt, checkoutBusy])

  // The commit menu closes on a click outside it, on Escape, and when the
  // window loses focus, so it never lingers over another row.
  useEffect(() => {
    if (menu === null) return
    const close = (event: MouseEvent): void => {
      // The secondary press that opens the menu must not close it again, and a
      // press inside the menu belongs to the action the user is picking.
      if (isSecondaryPress(event) || event.button !== 0) return
      const target = event.target
      if (target instanceof Element && target.closest('.history__context-menu')) return
      setMenu(null)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenu(null)
    }
    let blurTimer: ReturnType<typeof setTimeout> | null = null
    const onBlur = (): void => {
      if (blurTimer !== null) clearTimeout(blurTimer)
      blurTimer = setTimeout(() => {
        blurTimer = null
        if (!document.hasFocus()) setMenu(null)
      }, 120)
    }
    const onFocus = (): void => {
      if (blurTimer !== null) {
        clearTimeout(blurTimer)
        blurTimer = null
      }
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      if (blurTimer !== null) clearTimeout(blurTimer)
    }
  }, [menu])

  const layout = useMemo(
    () => (view.state === 'ready' ? layoutGraph(view.data.commits) : null),
    [view]
  )

  // Reaching the end of the list reads the next page, so scrolling keeps going
  // through the repository's history instead of stopping at the first window.
  const loadMoreOnScroll = (event: ReactUIEvent<HTMLDivElement>): void => {
    if (view.state !== 'ready' || !view.data.truncated || loadingMore) return
    const element = event.currentTarget
    if (element.scrollHeight - element.scrollTop - element.clientHeight > 160) return
    onLoadMore()
  }

  // The graph column's width: no entry follows the branches, an entry is the
  // width the user dragged it to. Keeping the repository with it means another
  // repository starts from the automatic width again.
  const [draggedGraphWidth, setDraggedGraphWidth] = useState<{
    readonly repo: string
    readonly width: number
  } | null>(null)
  const graphColumnWidth = draggedGraphWidth?.repo === repo ? draggedGraphWidth.width : null
  const [graphResizing, setGraphResizing] = useState(false)
  const graphResizeStop = useRef<(() => void) | null>(null)
  const commitsRef = useRef<HTMLDivElement>(null)
  const [commitsWidth, setCommitsWidth] = useState(0)

  // Leaving the panel mid-drag must not leave the window listening for pointers.
  useEffect(() => () => graphResizeStop.current?.(), [])

  // The panel can be dragged wider, so the graph's own limit depends on the
  // room its rows actually have.
  useLayoutEffect(() => {
    const element = commitsRef.current
    if (element === null) return
    const measure = (): void => {
      const next = element.getBoundingClientRect().width
      if (next > 0) setCommitsWidth((current) => (Math.abs(current - next) < 0.5 ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [layout])

  const maxGraphColumnWidth = useMemo(() => {
    if (commitsWidth <= 0) return INITIAL_GRAPH_WIDTH
    // The graph may use every pixel the list has to spare, so a wide history
    // with many lanes shows them all instead of clipping the rightmost ones.
    return Math.max(MIN_GRAPH_WIDTH, commitsWidth - MIN_TEXT_WIDTH)
  }, [commitsWidth])

  // The graph may be dragged narrow enough to clip its lanes: the user can
  // trade graph room for the commit's message.
  const minGraphColumnWidth = Math.min(MIN_GRAPH_WIDTH, maxGraphColumnWidth)

  // The sidebar opens at most three lanes wide, so the commit message keeps the
  // rest of the panel; the full view has room for the whole graph. The lanes
  // keep their fixed spacing either way, so a narrow column simply hides the
  // rightmost. A commit's ref pills also widen the column beside its node.
  const autoGraphColumnWidth = useMemo(() => {
    if (layout === null || view.state !== 'ready') return MIN_GRAPH_WIDTH
    const visibleLanes = expanded ? layout.lanes : Math.min(layout.lanes, DEFAULT_VISIBLE_LANES)
    let width = naturalGraphWidth(visibleLanes)
    for (const [index, commit] of view.data.commits.entries()) {
      const row = layout.rows[index]
      if (row === undefined || row.lane >= visibleLanes || commit.refs.length === 0) continue
      width = Math.max(width, laneX(row.lane) + 8 + refsPillWidth(commit.refs) + GUTTER_PADDING)
    }
    return Math.min(width, maxGraphColumnWidth)
  }, [layout, view, expanded, maxGraphColumnWidth])

  const graphColumn = Math.round(
    graphColumnWidth === null
      ? autoGraphColumnWidth
      : Math.max(minGraphColumnWidth, Math.min(graphColumnWidth, maxGraphColumnWidth))
  )

  const setGraphWidth = (width: number): void => {
    setDraggedGraphWidth({
      repo,
      width: Math.max(minGraphColumnWidth, Math.min(width, maxGraphColumnWidth))
    })
  }

  const beginGraphResize = (event: ReactMouseEvent<HTMLDivElement>): void => {
    event.stopPropagation()
    // A drag whose release was lost would fight this one over the same edge.
    graphResizeStop.current?.()
    const startX = event.clientX
    const startWidth = graphColumn
    const stop = followResizeDrag(event, {
      onMove: (clientX) => setGraphWidth(startWidth + clientX - startX),
      onEnd: () => {
        graphResizeStop.current = null
        setGraphResizing(false)
      }
    })
    if (stop === null) return
    graphResizeStop.current = stop
    setGraphResizing(true)
  }

  const resizeGraphWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 32 : 8
    if (event.key === 'ArrowLeft') setGraphWidth(graphColumn - step)
    else if (event.key === 'ArrowRight') setGraphWidth(graphColumn + step)
    else if (event.key === 'Home') setGraphWidth(minGraphColumnWidth)
    else if (event.key === 'End') setGraphWidth(maxGraphColumnWidth)
    else return
    event.preventDefault()
  }

  /**
   * Reads the repository before asking to move to a commit, so the warning can
   * name an operation in progress or uncommitted changes. A node that is the
   * tip of a branch is checked out as that branch, not as a detached commit.
   */
  const prepareCheckout = async (commit: HistoryCommit): Promise<void> => {
    if (view.state !== 'ready' || checkoutBusy) return
    const target = checkoutTarget(view.data.commits, view.data.headOid, commit)
    if (target.kind === 'current') {
      // A status read for a previously picked commit must not open its prompt.
      checkoutRequest.current += 1
      setCheckoutPrompt(null)
      setCheckoutError(null)
      setCheckoutNotice(t('history.checkout.alreadyHere'))
      return
    }

    const request = checkoutRequest.current + 1
    checkoutRequest.current = request
    setCheckoutNotice(null)
    setCheckoutError(null)
    const status = await window.seam.readRepositoryStatus(repo)
    if (request !== checkoutRequest.current) return

    const snapshot = status.ok ? status.value : null
    const dirty =
      snapshot !== null &&
      snapshot.summary.staged.length +
        snapshot.summary.unstaged.length +
        snapshot.summary.untracked.length +
        snapshot.summary.conflicts.length >
        0
    setCheckoutPrompt({
      commit,
      target,
      branch: view.data.head,
      operation: snapshot?.operation ?? null,
      dirty
    })
  }

  /** Starts the checkout once the warning is confirmed. */
  const confirmCheckout = async (): Promise<void> => {
    if (checkoutPrompt === null || checkoutBusy) return
    setCheckoutBusy(true)
    setCheckoutError(null)
    const target = checkoutPrompt.target
    const result =
      target.kind === 'branch'
        ? await window.seam.checkoutBranch({
            repo,
            branch: target.branch,
            createTracking: target.remote
          })
        : await window.seam.checkoutCommit({
            repo,
            commit: checkoutPrompt.commit.oid
          })
    if (!result.ok) {
      setCheckoutBusy(false)
      setCheckoutError(result.message || t('history.checkout.failed'))
      return
    }

    const shortId = checkoutPrompt.commit.shortId
    const branch = target.kind === 'branch' ? target.localBranch : null
    checkoutRequest.current += 1
    setCheckoutPrompt(null)
    setCheckoutError(null)
    setCheckoutBusy(false)
    onCheckedOut({ shortId, branch })
  }

  /** Closes the warning without touching the repository. */
  const closeCheckout = (): void => {
    if (checkoutBusy) return
    checkoutRequest.current += 1
    setCheckoutPrompt(null)
    setCheckoutError(null)
  }

  const beginCheckout = (commit: HistoryCommit): void => {
    void prepareCheckout(commit)
  }

  /** Opens the commit's menu with only the actions it can actually run. */
  const openCommitMenu = (event: ReactMouseEvent<HTMLElement>, commit: HistoryCommit): void => {
    if (!isSecondaryPress(event) || view.state !== 'ready') return
    event.preventDefault()
    const target = view.data.head
    const cherryPick = canCherryPick(view.data.commits, view.data.headOid, commit.oid)
    const sources = mergeSources(commit, target)
    if (!cherryPick && sources.length === 0) return

    // The menu must fit on screen even when the pointer is at its edge.
    const width = 280
    const height = 12 + (cherryPick ? 34 : 0) + sources.length * 34
    const margin = 8
    setMenu({
      commit,
      cherryPick,
      sources,
      target: target ?? '',
      x: Math.max(margin, Math.min(event.clientX, window.innerWidth - width - margin)),
      y: Math.max(margin, Math.min(event.clientY, window.innerHeight - height - margin))
    })
  }

  const checkoutBranch =
    checkoutPrompt !== null && checkoutPrompt.target.kind === 'branch'
      ? checkoutPrompt.target
      : null
  const checkoutCommitTarget =
    checkoutPrompt !== null && checkoutPrompt.target.kind === 'commit'
      ? checkoutPrompt.target
      : null
  const tagTips =
    checkoutPrompt === null
      ? []
      : checkoutPrompt.commit.refs
          .filter((reference) => reference.kind === 'tag')
          .map((reference) => reference.name)
  const checkoutTitle =
    checkoutPrompt === null
      ? ''
      : checkoutPrompt.operation !== null
        ? t('history.checkout.blockedTitle')
        : checkoutBranch !== null
          ? t(
              checkoutBranch.remote
                ? 'history.checkout.remoteTitle'
                : 'history.checkout.branchTitle',
              { branch: checkoutBranch.branch }
            )
          : t('history.checkout.title')

  return (
    <>
      <div className="history__sidebar">
        <div className="history__sidebar-header">
          <div className="history__sidebar-heading">
            <span className="history__sidebar-title">{t('history.title')}</span>
            <div className="history__sidebar-actions">
              {view.state === 'ready' && (
                <span className="history__count" data-testid="history-count">
                  {t('history.count', { count: view.data.commits.length })}
                </span>
              )}
              <button
                type="button"
                className="icon-button history__expand"
                data-testid="history-expand"
                title={t(expanded ? 'history.restore' : 'history.maximize')}
                aria-label={t(expanded ? 'history.restore' : 'history.maximize')}
                aria-pressed={expanded}
                onClick={onToggleExpanded}
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  {expanded ? (
                    <path d="M1.5 4.5h3v-3M10.5 7.5h-3v3M4.5 4.5l-3-3M7.5 7.5l3 3" />
                  ) : (
                    <path d="M4.5 1.5h-3v3M7.5 10.5h3v-3M1.5 1.5l3.5 3.5M10.5 10.5L7 7" />
                  )}
                </svg>
              </button>
            </div>
          </div>
          {checkoutNotice !== null && (
            <p
              className="history__sidebar-notice"
              role="status"
              data-testid="history-checkout-notice"
            >
              {checkoutNotice}
            </p>
          )}
        </div>

        <div className="history__sidebar-scroll" onScroll={loadMoreOnScroll}>
          {view.state === 'loading' && (
            <p className="history__sidebar-note" data-testid="history-loading">
              {t('history.loading')}
            </p>
          )}

          {view.state === 'error' && (
            <p
              className="history__sidebar-note history__sidebar-note--error"
              role="alert"
              data-testid="history-error"
            >
              {view.message}
            </p>
          )}

          {view.state === 'ready' && view.data.commits.length === 0 && (
            <p className="history__sidebar-note" data-testid="history-empty">
              {t('history.empty')}
            </p>
          )}

          {view.state === 'ready' && view.data.commits.length > 0 && layout !== null && (
            <>
              <div
                className="history__commits"
                ref={commitsRef}
                style={
                  {
                    '--history-gutter': `${graphColumn}px`
                  } as CSSProperties
                }
              >
                <ol
                  className={
                    expanded
                      ? 'history__sidebar-list'
                      : 'history__sidebar-list history__sidebar-list--compact'
                  }
                  data-testid="history-commits"
                >
                  {view.data.commits.map((commit, index) => {
                    const row = layout.rows[index]
                    if (row === undefined) return null
                    return (
                      <li key={commit.oid}>
                        <button
                          type="button"
                          className={
                            selectedOid === commit.oid
                              ? 'history__row history__row--selected'
                              : 'history__row'
                          }
                          data-testid="history-commit"
                          aria-current={selectedOid === commit.oid ? 'true' : undefined}
                          title={t('history.checkout.hint')}
                          onClick={() => onSelect(commit)}
                          onDoubleClick={() => beginCheckout(commit)}
                          onContextMenu={(event) => openCommitMenu(event, commit)}
                          onMouseDown={(event) => openCommitMenu(event, commit)}
                        >
                          <GraphCell row={row} lanes={layout.lanes} refs={commit.refs} />
                          <time
                            className="history__date"
                            dateTime={commit.authorDate}
                            title={formatDate(commit.authorDate, i18n.language)}
                          >
                            {formatShortDate(commit.authorDate, i18n.language)}
                          </time>
                          <span className="history__message">
                            <span className="history__subject" title={commit.subject}>
                              {commit.subject === '' ? t('history.noSubject') : commit.subject}
                            </span>
                          </span>
                          {expanded && (
                            <>
                              <span
                                className="history__author"
                                title={
                                  commit.authorEmail === ''
                                    ? commit.authorName
                                    : `${commit.authorName} <${commit.authorEmail}>`
                                }
                              >
                                {commit.authorName}
                              </span>
                              <code className="history__id" title={commit.oid}>
                                {commit.shortId}
                              </code>
                            </>
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ol>
                <div
                  className={
                    graphResizing
                      ? 'history__graph-resizer history__graph-resizer--active'
                      : 'history__graph-resizer'
                  }
                  data-testid="history-graph-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t('history.resizeGraph')}
                  aria-valuemin={Math.round(minGraphColumnWidth)}
                  aria-valuemax={Math.round(maxGraphColumnWidth)}
                  aria-valuenow={graphColumn}
                  title={t('history.resizeGraph')}
                  tabIndex={0}
                  onMouseDown={beginGraphResize}
                  onKeyDown={resizeGraphWithKeyboard}
                  onDoubleClick={() => setDraggedGraphWidth(null)}
                />
              </div>
              {view.data.truncated && (
                <p className="history__sidebar-note" data-testid="history-truncated">
                  {loadingMore
                    ? t('history.loadingMore')
                    : t('history.truncated', { count: view.data.commits.length })}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {menu !== null && (
        <div
          className="history__context-menu"
          role="menu"
          aria-label={t('history.menu.label')}
          data-testid="history-context-menu"
          style={{ left: menu.x, top: menu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {menu.cherryPick && (
            <button
              type="button"
              role="menuitem"
              className="history__context-action"
              data-testid="history-cherry-pick"
              onClick={() => {
                onCherryPick(menu.commit)
                setMenu(null)
              }}
            >
              {t('history.menu.cherryPick')}
            </button>
          )}
          {menu.sources.map((source) => (
            <button
              type="button"
              role="menuitem"
              className="history__context-action"
              key={source}
              data-testid="history-merge-branch"
              onClick={() => {
                onMerge(source)
                setMenu(null)
              }}
            >
              {t('history.menu.mergeBranch', { branch: source, target: menu.target })}
            </button>
          ))}
        </div>
      )}

      {checkoutPrompt !== null && (
        <div
          className="dialog dialog--stacked"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="history-checkout-title"
          data-testid="history-checkout"
        >
          <div className="dialog__panel history__checkout">
            <h2 className="dialog__title" id="history-checkout-title">
              {checkoutTitle}
            </h2>
            <p className="history__checkout-target" data-testid="history-checkout-target">
              <code className="history__id">{checkoutPrompt.commit.shortId}</code>
              <span title={checkoutPrompt.commit.subject}>
                {checkoutPrompt.commit.subject === ''
                  ? t('history.noSubject')
                  : checkoutPrompt.commit.subject}
              </span>
            </p>

            {checkoutPrompt.operation !== null ? (
              <>
                <p className="dialog__error" role="alert" data-testid="history-checkout-blocked">
                  {t('history.checkout.operation', { operation: checkoutPrompt.operation })}
                </p>
                <div className="dialog__actions">
                  <button
                    type="button"
                    className="dialog__button"
                    onClick={closeCheckout}
                    autoFocus
                  >
                    {t('history.close')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="dialog__explain" data-testid="history-checkout-warning">
                  {checkoutBranch !== null
                    ? t(
                        checkoutBranch.remote
                          ? 'history.checkout.remote'
                          : 'history.checkout.branch',
                        { branch: checkoutBranch.localBranch }
                      )
                    : checkoutCommitTarget?.relation === 'past' && checkoutPrompt.branch !== null
                      ? t('history.checkout.past', { branch: checkoutPrompt.branch })
                      : t('history.checkout.other', { id: checkoutPrompt.commit.shortId })}
                </p>
                {tagTips.length > 0 && (
                  <p className="dialog__notice">
                    {t('history.checkout.tagTip', { tags: tagTips.join(', ') })}
                  </p>
                )}
                {checkoutPrompt.dirty && (
                  <p className="dialog__notice" data-testid="history-checkout-dirty">
                    {t('history.checkout.dirty')}
                  </p>
                )}
                {checkoutError !== null && (
                  <p className="dialog__error" role="alert" data-testid="history-checkout-error">
                    {checkoutError}
                  </p>
                )}
                <div className="dialog__actions">
                  <button
                    type="button"
                    className="dialog__button"
                    onClick={closeCheckout}
                    disabled={checkoutBusy}
                    autoFocus
                  >
                    {t('history.checkout.cancel')}
                  </button>
                  <button
                    type="button"
                    className="dialog__button history__checkout-confirm"
                    data-testid="history-checkout-confirm"
                    onClick={() => void confirmCheckout()}
                    disabled={checkoutBusy}
                  >
                    {t(
                      checkoutBusy
                        ? 'history.checkout.checkingOut'
                        : checkoutBranch !== null
                          ? 'history.checkout.confirmBranch'
                          : 'history.checkout.confirm'
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
