import { env } from 'src/config/env';

export const HEALTH_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: env.RATE_LIMIT_ENABLED ? 120 : 9999,
  },
};

export const WEBHOOK_THROTTLE = {
  default: {
    ttl: 60_000,
    limit: env.RATE_LIMIT_ENABLED ? 1_000 : 9999,
  },
};
