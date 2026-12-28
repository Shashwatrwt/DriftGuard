-- M2c-1 (M2 spec §7 amendment A3, ADR 0017 item 12): forward-only. Extends the action list by the three actions that
-- M2c-1 emits (org.updated, project.created, project.updated). ADD CONSTRAINT scans audit_events under a lock; fine at
-- this size, use NOT VALID then VALIDATE CONSTRAINT when the table is large. The member.* actions follow in M2c-2.
ALTER TABLE "audit_events" DROP CONSTRAINT "audit_events_action_check";--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_action_check" CHECK ("audit_events"."action" IN ('org.created', 'member.added', 'org.updated', 'project.created', 'project.updated'));