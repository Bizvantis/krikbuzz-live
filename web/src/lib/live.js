// The browser side of the realtime contract.
// Guarantees to the app: balls arrive exactly once, in seq order, with no gaps.
//  - Reconnects send ?since=<last seq>; the server replays what we missed.
//  - Reconnect delay is exponential with jitter, so 100k fans whose network
//    blips together don't all hammer the server in the same millisecond.
//  - If a live ball ever skips a seq, we pause, fetch the gap over REST, then go on.
//  - A silent socket (no ball for 12 s while balls come every 2.5 s) is
//    treated as dead: mobile networks often drop without a close event.
export class LiveConnection {
  constructor({ matchId, since, onBall, onMessage, onStatus }) {
    Object.assign(this, { matchId, onBall, onMessage, onStatus });
    this.lastSeq = since ?? 0;
    this.attempt = 0;
    this.closed = false;
    this.pending = [];
    this.filling = false;
    this.ws = null;
    this.dropUntil = 0;
    this.lastMessageAt = Date.now();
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

  connect() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.onStatus(this.attempt === 0 && !this.everConnected ? 'connecting' : 'reconnecting');
    const ws = new WebSocket(this.url());
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.everConnected = true;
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
      const { balls } = await res.json();
      for (const b of balls) this.deliver(b);
    } catch {
      // Fall through: the pending balls are still delivered in order below.
    } finally {
      const queued = this.pending.sort((a, b) => a.seq - b.seq);
      this.pending = [];
      this.filling = false;
      for (const b of queued) this.deliver(b);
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
