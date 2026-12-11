export class Cdp {
  pending = new Map();
  next = 0;
  static async connect() {
    const port = process.env.QFAV_BROWSER_PORT || '9333';
    const v = await fetch(`http://127.0.0.1:${port}/json/version`).then(r => r.json());
    const c = new Cdp();
    c.socket = new WebSocket(v.webSocketDebuggerUrl);
    await new Promise(r => c.socket.onopen = r);
    c.socket.onmessage = e => {
      const m = JSON.parse(e.data);
      if (!m.id) return;
      const p = c.pending.get(m.id);
      if (!p) return;
      clearTimeout(p.timer);
      c.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(method + ' timed out')); }, 30000);
      this.pending.set(id, {resolve, reject, timer});
      this.socket.send(JSON.stringify({id, method, params, sessionId}));
    });
  }
  async page(url) {
    const {targetId} = await this.send('Target.createTarget', {url});
    const {sessionId} = await this.send('Target.attachToTarget', {targetId, flatten: true});
    return {targetId, sessionId};
  }
  async eval(page, expression, userGesture = false) {
    const r = await this.send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true, userGesture}, page.sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  }
  close() { this.socket.close(); }
}
export const wait = ms => new Promise(r => setTimeout(r, ms));
