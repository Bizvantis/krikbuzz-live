// The browser side of the realtime contract.
// Guarantees to the app: balls arrive exactly once, in seq order, with no gaps.
//  - Reconnects send ?since=<last seq>; the server replays what we missed.
//  - Reconnect delay is exponential with jitter, so 100k fans whose network
//    blips together don't all hammer the server in the same millisecond.
//  - If a live ball ever skips a seq, we pause, fetch the gap over REST, then go on.
//  - A silent socket (no ball for 12 s while balls come every 2.5 s) is
//    treated as dead: mobile networks often drop without a close event.
//  - After a long absence (a phone asleep overnight) we take a fresh snapshot
//    instead of replaying thousands of balls the fan can no longer use.
const LONG_ABSENCE_MS = 10 * 60 * 1000;

export class LiveConnection {
  /** @param resync async () => latest seq, after loading a fresh snapshot into the app */
  constructor({ matchId, since, lastSeenAt, onBall, onMessage, onStatus, resync }) {
    Object.assign(this, { matchId, onBall, onMessage, onStatus, resync });
    // Did the fan already have balls before this connection? Either from an earlier
    // connection, or from the scorecard saved on the device while offline.
    this.hadBalls = lastSeenAt !== undefined;
    this.reconnected = false;
    this.lastSeq = since ?? 0;
    this.attempt = 0;
    this.closed = false;
    this.pending = [];
    this.filling = false;
    this.ws = null;
    this.dropUntil = 0;
    this.lastMessageAt = lastSeenAt ?? Date.now();
    this.onOnline = () => this.reconnectNow();
    window.addEventListener('online', this.onOnline);
    this.watchdog = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN && Date.now() - this.lastMessageAt > 12000) this.ws.close(4001, 'stale');
    }, 4000);
  }

  url() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/ws?matchId=${encodeURIComponent(this.matchId)}&since=${this.lastSeq}&channels=all`;
  }

  async connect() {
    // The backoff timer and the browser's "online" event can both land here.
    if (this.closed || this.resyncing || this.ws?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(this.timer);
    this.onStatus(this.attempt === 0 && !this.hadBalls ? 'connecting' : 'reconnecting');
    if (Date.now() - this.lastMessageAt > LONG_ABSENCE_MS) {
      this.resyncing = true;
      try {
        this.lastSeq = await this.resync();
        this.lastMessageAt = Date.now();
      } catch {
        this.onStatus('offline');
        return this.scheduleReconnect();
      } finally {
        this.resyncing = false;
      }
      if (this.closed) return;
    }
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.reconnected = this.hadBalls;
      this.hadBalls = true;
      this.lastMessageAt = Date.now();
      this.onStatus('live');
    };
    ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'ball') this.handleBall(msg);
      else this.onMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      this.onStatus(navigator.onLine === false || Date.now() < this.dropUntil ? 'offline' : 'reconnecting');
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  scheduleReconnect() {
    clearTimeout(this.timer);
    const backoff = Math.min(10000, 500 * 2 ** this.attempt) * (0.5 + Math.random());
    const wait = Math.max(backoff, this.dropUntil - Date.now());
    this.attempt += 1;
    this.timer = setTimeout(() => this.connect(), wait);
  }

  reconnectNow() {
    if (this.closed || Date.now() < this.dropUntil) return;
    if (this.ws?.readyState === WebSocket.OPEN) return;
    this.attempt = 0;
    this.connect();
  }

  handleBall(ball) {
    if (ball.seq <= this.lastSeq) return;
    if (this.filling || (this.lastSeq > 0 && ball.seq > this.lastSeq + 1)) {
      this.pending.push(ball);
      if (!this.filling) this.fillGap();
      return;
    }
    this.deliver(ball);
  }

  deliver(ball) {
    if (ball.seq <= this.lastSeq) return;
    this.lastSeq = ball.seq;
    this.onBall(ball);
  }

  async fillGap() {
    this.filling = true;
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(this.matchId)}/balls?since=${this.lastSeq}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { balls } = await res.json();
      for (const b of balls) this.deliver(b);
      for (const b of this.pending.sort((x, y) => x.seq - y.seq)) this.deliver(b);
    } catch {
      // Never apply balls on top of a hole: the score would be wrong for the rest
      // of the game. Reconnect with our last good seq and let the server replay.
      this.ws?.close(4002, 'gap fill failed');
    } finally {
      this.pending = [];
      this.filling = false;
    }
  }

  /** Demo helper: pretend the network dropped for `ms`, then reconnect with ?since. */
  simulateDrop(ms = 8000) {
    this.dropUntil = Date.now() + ms;
    this.onStatus('offline');
    this.ws?.close(4000, 'simulated drop');
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.watchdog);
    window.removeEventListener('online', this.onOnline);
    this.ws?.close(1000);
  }
}
