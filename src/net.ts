import type { ClientMsg, ServerMsg } from './protocol';

const SESSION_KEY = 'bingo-online';

interface Session {
  code: string;
  token: string;
  name: string;
}

/** WebSocket connection to the room server, with automatic reconnect + rejoin.
 *  The seat token lives in sessionStorage: a refresh keeps your seat, a new tab is a new player. */
export class Net {
  private ws: WebSocket | null = null;
  private outbox: ClientMsg[] = [];
  private retry = 0;
  session: Session | null = null;
  /** Name to use for the next create/join. */
  name = '';
  onMessage: (m: ServerMsg) => void = () => {};
  onStatus: (connected: boolean) => void = () => {};

  constructor() {
    try {
      this.session = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      this.session = null;
    }
  }

  connect() {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus(true);
      // Re-attach to the room we were in (survives refreshes and dropped Wi-Fi).
      if (this.session && !this.outbox.some((m) => m.t === 'create' || m.t === 'join')) {
        ws.send(JSON.stringify({ t: 'join', code: this.session.code, token: this.session.token, name: this.session.name }));
      }
      for (const m of this.outbox.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = (e) => {
      let m: ServerMsg;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.t === 'joined') {
        this.session = { code: m.code, token: m.token, name: this.name || this.session?.name || '' };
        this.save();
      }
      this.onMessage(m);
    };
    ws.onclose = () => {
      this.ws = null;
      this.onStatus(false);
      if (!this.session && !this.outbox.length) return;
      setTimeout(() => this.connect(), Math.min(8000, 500 * 2 ** this.retry++));
    };
  }

  send(m: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
    else {
      this.outbox.push(m);
      this.connect();
    }
  }

  save() {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session));
  }

  leave() {
    // Tell the server we're gone for good (not just disconnected), then drop the connection.
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: 'leave' }));
    this.outbox = [];
    this.session = null;
    sessionStorage.removeItem(SESSION_KEY);
    this.ws?.close();
  }
}
