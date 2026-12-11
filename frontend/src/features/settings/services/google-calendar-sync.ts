import { toast } from 'sonner'
import { supabase } from '@/lib/supabase-client'

const SYNC_FAILED_TOAST_ID = 'google-calendar-sync-failed'

/** Returns null on success, otherwise the best available error message. */
async function invokeSync(
  body: { operation: 'upsert'; taskId: string } | { operation: 'delete'; googleEventId: string },
): Promise<string | null> {
  try {
    const { error } = await supabase.functions.invoke('sync-google-calendar', { body })
    if (!error) return null
    // FunctionsHttpError carries the Response; the function puts the real
    // reason (e.g. Google's API error) in its JSON body.
    const response = (error as { context?: unknown }).context
    if (response instanceof Response) {
      try {
        const payload = (await response.clone().json()) as { error?: string }
        if (payload.error) return payload.error
      } catch {
        // fall through to the generic message
      }
      return `HTTP ${response.status}`
    }
    return error.message
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

function notifySyncFailed(reason: string): void {
  // Same id so a burst of failures shows a single toast instead of a stack.
  toast.error(`Could not sync with Google Calendar: ${reason.slice(0, 200)}`, {
    id: SYNC_FAILED_TOAST_ID,
  })
}

/**
 * Fire-and-forget: task CRUD must never fail or block because Google
 * Calendar sync failed (token expired, API down, user never connected it).
 * The Edge Function itself no-ops if the user hasn't connected a calendar.
 * Failures are surfaced as a toast rather than swallowed silently.
 */
export function syncTaskToGoogleCalendar(taskId: string): void {
  void invokeSync({ operation: 'upsert', taskId }).then((reason) => {
    if (reason) notifySyncFailed(reason)
  })
}

export function deleteGoogleCalendarEvent(googleEventId: string): void {
  void invokeSync({ operation: 'delete', googleEventId }).then((reason) => {
    if (reason) notifySyncFailed(reason)
  })
}

export interface SyncAllResult {
  total: number
  failed: number
  firstError: string | null
}

/**
 * Backfill: pushes every open task that has a due date but no Google event yet
 * (created before connecting, or whose earlier sync failed). Safe to re-run —
 * tasks that already have an event are not touched.
 */
export async function syncAllTasksToGoogleCalendar(): Promise<SyncAllResult> {
  const { data, error } = await supabase
    .from('tasks')
    .select('id')
    .not('due_date', 'is', null)
    .is('google_event_id', null)
    .not('status', 'in', '(COMPLETED,ARCHIVED)')
  if (error) throw new Error(error.message)

  const ids = (data ?? []).map((row) => (row as { id: string }).id)
  let failed = 0
  let firstError: string | null = null
  for (const taskId of ids) {
    const reason = await invokeSync({ operation: 'upsert', taskId })
    if (reason) {
      failed++
      firstError ??= reason
    }
  }
  return { total: ids.length, failed, firstError }
}
