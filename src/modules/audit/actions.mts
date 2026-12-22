/**
 * Every `audit_event.action` a service of qPanel writes, by name, as the parent `docs/data-model.md` lists them ("Audit actions"):
 * what the log can be filtered by. The column is free text, so an action a new writer adds is added here in the same change, or the
 * log cannot be filtered by it. Sorted, because the SPA shows the list as it comes.
 */
export const AUDIT_ACTIONS = [
  'admin_password_reset',
  'admin_setup',
  'email_change_refused',
  'email_change_requested',
  'email_changed',
  'login_failed',
  'login_succeeded',
  'master_key_rewrapped',
  'password_change_refused',
  'password_changed',
  'password_confirm_refused',
  'refresh_reuse_detected',
  'secret_created',
  'secret_removed',
  'secret_replaced',
  'secret_revealed',
  'ssh_knock_sent'
] as const

export type AuditActionName = (typeof AUDIT_ACTIONS)[number]
