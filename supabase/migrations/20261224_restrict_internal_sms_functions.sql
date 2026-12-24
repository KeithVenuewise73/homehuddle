-- Applied to production 2026-12-24. These routines queue text messages and are only
-- meant to be called by database triggers and scheduled jobs.
-- Reverse with: grant execute on function <name> to anon, authenticated;
revoke execute on function public.enqueue_internal_alert(text, text, text), public.queue_member_confirmation(uuid, text), public.queue_owner_member_summary(uuid), public.escalate_stale_leads() from public, anon, authenticated;
grant execute on function public.enqueue_internal_alert(text, text, text), public.queue_member_confirmation(uuid, text), public.queue_owner_member_summary(uuid), public.escalate_stale_leads() to service_role;
