import { env } from 'src/config/env';

export const HEALTH_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: env.NODE_ENV === 'test' ? 9999 : 120,
  },
};

export const WEBHOOK_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: env.NODE_ENV === 'test' ? 9999 : 1_000,
  },
};
