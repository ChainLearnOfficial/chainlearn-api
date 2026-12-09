import Redis from "ioredis";
import { config } from "./index.js";
import { logger } from "../utils/logger.js";

const MAX_RECONNECT_DELAY_MS = 2000;
let isShuttingDown = false;

export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: 3,
  retryStrategy(times) {
    if (isShuttingDown) {
      return null;
    }
    const delay = Math.min(times * 200, MAX_RECONNECT_DELAY_MS);
    logger.warn({ attempt: times, delayMs: delay }, "Redis reconnecting");
    return delay;
  },
});

redis.on("error", (err) => {
  logger.error({ err }, "Redis connection error");
});

redis.on("connect", () => {
  logger.info("Redis connected");
});

export async function closeRedis(): Promise<void> {
  isShuttingDown = true;
  await redis.quit();
}
