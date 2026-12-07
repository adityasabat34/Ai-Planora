export const NOTIFICATION_QUEUE = 'planora-notifications';
export const INVITATION_EMAIL_QUEUE = 'planora-invitation-email';
export const EVENT_ALERT_QUEUE = 'planora-event-alerts';
export const REMINDER_QUEUE = 'planora-reminders';

export type OutboxJobData = { outboxEventId: string };
