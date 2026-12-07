export const EVENT_TRASH_RETENTION_MS = 21 * 24 * 60 * 60 * 1000;
export const EVENT_CLEANUP_BATCH_SIZE = 500;
export const MEETING_LINK_SCHEME = /^https?:\/\//i;
export const MEETING_LINK_URL_OPTIONS = {
  protocols: ['http', 'https'], require_protocol: true, require_tld: false, disallow_auth: true,
};
