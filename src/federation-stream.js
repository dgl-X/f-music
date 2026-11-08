import { Readable } from 'node:stream';

// Time only outstanding reads, not the whole song or a paused downstream client.
export function guardFederationBody(response, request, idleTimeoutMs = 30000) {
  if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) throw new Error('Invalid stream idle timeout');
  response.on('error', () => {}); // A peer may fail before the consumer starts reading.
  const body = Readable.from((async function* () {
    const iterator = response[Symbol.asyncIterator]();
    try {
      while (true) {
        let timer;
        let arm;
        const suspended = () => body.listenerCount('data') > 0 && body.readableFlowing === false;
        const pause = () => { if (suspended()) clearTimeout(timer); };
        const expired = new Promise((_, reject) => {
          arm = () => {
            clearTimeout(timer);
            if (suspended()) return;
            timer = setTimeout(() => {
              const error = Object.assign(new Error('Исходная нода перестала передавать аудио'), { code:'stream_idle_timeout' });
              reject(error);
              response.destroy(error);
              request.destroy(error);
            }, idleTimeoutMs);
            timer.unref();
          };
          body.on('pause', pause);
          body.on('resume', arm);
          arm();
        });
        let item;
        try { item = await Promise.race([iterator.next(), expired]); }
        finally { clearTimeout(timer); body.off('pause', pause); body.off('resume', arm); }
        if (item.done) return;
        yield item.value;
      }
    } finally {
      response.destroy();
      request.destroy();
    }
  })(), { objectMode:false, highWaterMark:1 });
  body.statusCode = response.statusCode;
  body.headers = response.headers;
  // Callers discard HTTP error bodies with resume(); that must not crash Node.
  body.on('error', () => {});
  body.once('close', () => { response.destroy(); request.destroy(); });
  return body;
}
