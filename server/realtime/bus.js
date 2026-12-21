// The event bus between server instances.
// Without REDIS_URL it is an in-process EventEmitter (one instance).
// With REDIS_URL every instance publishes to and subscribes from one Redis
// channel, so a ball bowled by the leader reaches the sockets of every instance.
// One channel keeps delivery ordered, which the seq-gap check relies on.
import { EventEmitter } from 'node:events';
import Redis from 'ioredis';
import { log } from '../log.js';

const CHANNEL = 'krikbuzz:events';

export function createBus({ redisUrl, instanceId }) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(50);
  const deliver = (evt) => emitter.emit('event', evt);

  if (!redisUrl) {
    return {
      kind: 'local',
      redis: null,
      publish: async (evt) => deliver({ ...evt, from: instanceId }),
      onEvent: (fn) => emitter.on('event', fn),
      close: async () => {},
    };
  }

  const opts = { maxRetriesPerRequest: 2, enableReadyCheck: true, lazyConnect: false };
  const pub = new Redis(redisUrl, opts);
  const sub = new Redis(redisUrl, opts);
  pub.on('error', (err) => log.warn('redis pub error', { err: err.message }));
  sub.on('error', (err) => log.warn('redis sub error', { err: err.message }));
  sub.subscribe(CHANNEL).then(() => log.info('subscribed to redis channel', { channel: CHANNEL }));
  sub.on('message', (_channel, raw) => {
    try {
      deliver(JSON.parse(raw));
    } catch (err) {
      log.warn('bad bus message', { err: err.message });
    }
  });

  return {
    kind: 'redis',
    redis: pub,
    async publish(evt) {
      try {
        await pub.publish(CHANNEL, JSON.stringify({ ...evt, from: instanceId }));
      } catch (err) {
        // Redis is down: at least this instance's fans keep receiving.
        // Other instances catch up through their seq-gap check against the DB.
        log.warn('redis publish failed, delivering locally', { err: err.message });
        deliver({ ...evt, from: instanceId });
      }
    },
    onEvent: (fn) => emitter.on('event', fn),
    async close() {
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}
