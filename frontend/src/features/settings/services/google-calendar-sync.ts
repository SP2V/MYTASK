import { toast } from 'sonner'
import { supabase } from '@/lib/supabase-client'

const SYNC_FAILED_TOAST_ID = 'google-calendar-sync-failed'

async function invokeSync(
  body: { operation: 'upsert'; taskId: string } | { operation: 'delete'; googleEventId: string },
): Promise<boolean> {
  try {
    const { error } = await supabase.functions.invoke('sync-google-calendar', { body })
    return !error
  } catch {
    return false
  }
}

function notifySyncFailed(): void {
  // Same id so a burst of failures shows a single toast instead of a stack.
  toast.error('Could not sync with Google Calendar. Use "Sync all tasks" in Settings to retry.', {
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
  void invokeSync({ operation: 'upsert', taskId }).then((ok) => {
    if (!ok) notifySyncFailed()
  })
}

export function deleteGoogleCalendarEvent(googleEventId: string): void {
  void invokeSync({ operation: 'delete', googleEventId }).then((ok) => {
    if (!ok) notifySyncFailed()
  })
}

export interface SyncAllResult {
  total: number
  failed: number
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
  for (const taskId of ids) {
    if (!(await invokeSync({ operation: 'upsert', taskId }))) failed++
  }
  return { total: ids.length, failed }
}
