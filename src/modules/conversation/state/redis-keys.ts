import { DAY_SECONDS, HOUR_SECONDS, MINUTE_SECONDS } from 'src/utils/time/duration';

export const INBOUND_PREFIX = 'whatsapp:inbound';
export const ORDER_PREFIX = 'conversation:order';
export const LOCK_PREFIX = 'conversation:lock';
export const IDENTITY_PREFIX = 'conversation:identity';
export const CPF_ATTEMPTS_PREFIX = 'conversation:cpf-attempts';
export const BLOCKED_PREFIX = 'conversation:cpf-blocked';
export const MISUNDERSTOOD_PREFIX = 'conversation:misunderstood';
export const OFFENSE_PREFIX = 'conversation:offense';
export const EMERGENCY_PREFIX = 'conversation:emergency';
export const SALE_NOTICE_PREFIX = 'conversation:sale-notice';
export const RECENT_SALE_PREFIX = 'conversation:recent-sale';
export const REMINDER_SET = 'conversation:reminders';

export const IDENTITY_TTL_SECONDS = 7 * DAY_SECONDS;
export const CPF_WINDOW_SECONDS = HOUR_SECONDS;
export const BLOCK_TTL_SECONDS = HOUR_SECONDS;
export const MISUNDERSTOOD_TTL_SECONDS = 15 * MINUTE_SECONDS;
export const OFFENSE_TTL_SECONDS = HOUR_SECONDS;
export const INBOUND_TTL_SECONDS = DAY_SECONDS;
export const ORDER_TTL_SECONDS = 15 * MINUTE_SECONDS;
export const SALE_NOTICE_TTL_SECONDS = DAY_SECONDS;
export const EMERGENCY_TTL_SECONDS = 10 * MINUTE_SECONDS;
export const RECENT_SALE_TTL_SECONDS = 10 * MINUTE_SECONDS;
