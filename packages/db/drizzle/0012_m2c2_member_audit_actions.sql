-- M2c-2 (M2 spec §7, ADR 0017): forward-only. Extends the action list by the three member actions that the members
-- repository emits (member.role_changed, member.removed, member.left). DROP + ADD, the same shape as 0011.
-- Not NOT VALID + VALIDATE: the migration runner applies every pending file in ONE transaction (V20), so a later
-- VALIDATE in the same run would still hold ACCESS EXCLUSIVE until COMMIT and gain nothing. NOT VALID alone (never
-- validated) would skip the scan but leave convalidated = false for good. audit_events is small at this stage. For a
-- large table the real fix is two separate transactions (a runner change, not part of this slice).
ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_action_check";--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_action_check" CHECK ("audit_events"."action" IN ('org.created', 'member.added', 'org.updated', 'project.created', 'project.updated', 'member.role_changed', 'member.removed', 'member.left'));
