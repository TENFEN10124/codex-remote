// Store only a display label and references. Always ask the desktop for fresh history.
export type Bookmark = { workspace: string; label: string; thread: string }
export const bookmarkKey = (agent: string) => 'lastChat.' + agent

export function bookmark(workspace: string, label: string, thread?: string): Bookmark {
  return {
    workspace,
    label: Array.from(label || '')
      .slice(0, 100)
      .join(''),
    thread: thread && thread !== 'cli' ? thread : '',
  }
}

export function parseBookmark(raw?: string | null): Bookmark | undefined {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      typeof value?.workspace !== 'string' ||
      (value.workspace !== '' && !/^[a-f0-9]{24}$/.test(value.workspace)) ||
      typeof value.label !== 'string' ||
      typeof value.thread !== 'string' ||
      value.thread.length > 200
    )
      return
    return bookmark(value.workspace, value.label, value.thread)
  } catch {
    return
  }
}

// A missing workspace invalidates its thread, even if another workspace has the same name.
export function restoreTarget(saved: Bookmark, spaces?: { id: string }[]) {
  if (saved.workspace && !spaces?.some((w) => w.id === saved.workspace)) return
  return { workspace: saved.workspace, thread: saved.thread }
}
