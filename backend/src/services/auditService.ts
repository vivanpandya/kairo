import type { AppLogger } from '../config/logger.js';
import { sha256Hex } from '../utils/redaction.js';

export type AuditEventName =
  | 'auth.register_requested'
  | 'auth.email_verified'
  | 'auth.login_succeeded'
  | 'auth.login_mfa_challenge'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.password_reset_requested'
  | 'auth.password_reset_completed'
  | 'auth.password_changed'
  | 'auth.session_revoked'
  | 'auth.session_evicted'
  | 'auth.passkey_enrolled'
  | 'auth.passkey_removed'
  | 'auth.passkey_verified'
  | 'auth.recovery_codes_regenerated'
  | 'auth.recovery_code_used'
  | 'admin.analytics_accessed'
  | 'admin.role_promoted'
  | 'security.access_denied'
  | 'security.rate_limited'
  | 'security.dependency_failure';

export interface AuditRecordInput {
  event: AuditEventName;
  outcome: 'ok' | 'denied' | 'error';
  traceId?: string;
  actorUserId?: string;
  code?: string;
}

/**
 * Emits allowlisted structured security audit events using pseudonymous actor
 * references (truncated SHA-256 of immutable user ID). Never logs raw emails,
 * IP addresses, prompts, tokens, passwords, or exception strings.
 */
export class AuditService {
  constructor(private readonly logger: AppLogger) {}

  record(input: AuditRecordInput): void {
    const actorRef = input.actorUserId ? sha256Hex(input.actorUserId).slice(0, 16) : undefined;
    this.logger.info(
      {
        audit: true,
        event: input.event,
        outcome: input.outcome,
        ...(input.traceId ? { traceId: input.traceId } : {}),
        ...(actorRef ? { actorRef } : {}),
        ...(input.code ? { code: input.code } : {}),
      },
      'security.audit',
    );
  }
}
