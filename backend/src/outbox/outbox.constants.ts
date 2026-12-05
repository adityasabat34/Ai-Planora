export const NOTIFICATION_QUEUE = 'planora-notifications';
export const INVITATION_EMAIL_QUEUE = 'planora-invitation-email';
export const EVENT_ALERT_QUEUE = 'planora-event-alerts';

export type OutboxJobData = { outboxEventId: string };
