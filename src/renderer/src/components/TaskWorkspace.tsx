import type { ReactElement, ReactNode } from 'react'

export interface TaskWorkspaceProps {
  /** Accessible name of the one-time workspace. */
  label: string
  /** Extra class names that keep release/welcome specific styling scoped. */
  className?: string
  /** More room for the embedded discovery card. */
  wide?: boolean
  /**
   * The embedded content owns the scroll area (for example the discovery
   * list). The workspace then keeps its head/footer fixed and never scrolls
   * itself, so a long review has exactly one scroll container.
   */
  review?: boolean
  head: ReactNode
  children: ReactNode
  footer?: ReactNode
}

/**
 * Shared shell for one-time startup workspaces (upgrade, first use, future
 * release recipes). It only owns layout and material tokens: release-specific
 * copy, progress and actions are supplied by the caller.
 */
export default function TaskWorkspace({
  label,
  className = '',
  wide = false,
  review = false,
  head,
  children,
  footer
}: TaskWorkspaceProps): ReactElement {
  return (
    <section
      className={[
        'welcome',
        'glass',
        'task-workspace',
        wide ? 'task-workspace-wide' : '',
        review ? 'task-workspace-review' : '',
        className
      ].filter(Boolean).join(' ')}
      aria-label={label}
      data-review={review ? 'true' : 'false'}
    >
      <header className="task-workspace-head">{head}</header>
      <div
        className="task-workspace-body"
        // A scroll container must be reachable with a keyboard on its own. In
        // review mode the embedded list is the scroll container instead.
        tabIndex={review ? undefined : 0}
        aria-label={review ? undefined : `${label}内容`}
      >
        {children}
      </div>
      {footer && <footer className="task-workspace-foot">{footer}</footer>}
    </section>
  )
}
