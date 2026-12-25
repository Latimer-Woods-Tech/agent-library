// The Chrome DevTools harness the browser end-to-end checks share: wait for a server, drive
// pages over one DevTools connection, open pages in separate browser contexts (each its own
// storage, like separate phones), and report checks in TAP form.

/**
 * Checks reported in TAP form.
 */
export class Tap {
  constructor() {
    this.count = 0;
    this.failures = 0;
  }

  /**
   * Report one check.
   *
   * :param ok: Whether it passed.
   * :param name: What it checks.
   * :param detail: Shown when it fails.
   */
  check(ok, name, detail) {
    this.count += 1;
    if (!ok) this.failures += 1;
    console.log(`${ok ? "ok" : "not ok"} ${this.count} - ${name}${ok ? "" : `\n  # ${JSON.stringify(detail)}`}`);
  }

  end() {
    console.log(`1..${this.count}\n# pass ${this.count - this.failures}\n# fail ${this.failures}`);
    return this.failures ? 1 : 0;
  }
}

export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until a URL answers.
 *
 * :param url: The URL.
 * :param ms: How long to wait.
 */
export async function waitFor(url, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not up yet.
    }
    await pause(200);
  }
  throw new Error(`${url} did not answer`);
}

/**
 * A Chrome DevTools connection with flat sessions, one per page.
 */
export class Browser {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.created = [];
    this.errors = [];
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        message.error ? reject(new Error(message.error.message)) : resolve(message.result);
      } else if (message.method === "Target.targetCreated" && message.params.targetInfo.type === "page") {
        this.created.push(message.params.targetInfo);
      } else if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      }
    });
  }

  static async connect(port) {
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
    const browser = new Browser(ws);
    await browser.send("Target.setDiscoverTargets", { discover: true });
    return browser;
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async attach(targetId) {
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    await this.send("Runtime.enable", {}, sessionId);
    return new Page(this, sessionId);
  }

  /**
   * Open a page, in a browser context when one is given.
   *
   * :param url: The page.
   * :param context: A browser context id from context(), or undefined for the default one.
   */
  async open(url, context) {
    const { targetId } = await this.send("Target.createTarget", { url, ...(context ? { browserContextId: context } : {}) });
    const page = await this.attach(targetId);
    await page.until("document.readyState === 'complete'");
    return page;
  }

  /**
   * A new browser context: its own storage and keys, like a separate phone.
   *
   * :return: A promise of the context id.
   */
  async context() {
    return (await this.send("Target.createBrowserContext")).browserContextId;
  }

  /**
   * Wait for a pop-up window opened after `since` targets were known, and attach to it.
   */
  async popup(since, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const target = this.created.slice(since).find((t) => t.openerId);
      if (target) return this.attach(target.targetId);
      await pause(100);
    }
    throw new Error("No pop-up window opened");
  }
}

/**
 * One attached page.
 */
export class Page {
  constructor(browser, sessionId) {
    this.browser = browser;
    this.sessionId = sessionId;
  }

  async eval(expression, { gesture = false } = {}) {
    const result = await this.browser.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: gesture }, this.sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  async until(expression, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try {
        if (await this.eval(expression)) return;
      } catch {
        // The page is still loading.
      }
      await pause(100);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  /**
   * Load the page again and wait for it.
   */
  async reload() {
    await this.eval("location.reload(); true");
    await pause(300);
    await this.until("document.readyState === 'complete'");
  }

  /**
   * The text of the first element matching a selector, or "".
   */
  async text(selector) {
    return this.eval(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
  }

  /**
   * Click the first button whose text includes `text`, as the visitor would.
   */
  async click(text) {
    await this.until(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled)`);
    await this.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${JSON.stringify(text)}) && !b.disabled).click()`, { gesture: true });
  }
}

/**
 * The checks every page gets on a phone: at 390px wide nothing scrolls sideways, the page's own
 * words never call food "safe" (the lot's end time is the demo's own rule, not food advice), and
 * optionally every control is at least 24px in both directions so a thumb can hit it.
 *
 * Words quoted from the recorded run (marked data-verbatim) are what an agent said, kept word for
 * word, so they are not the page's own words and are left out. Hidden text (a closed summary, a
 * template) is included: a visitor can open it.
 *
 * :param page: The page, already loaded.
 * :param check: The tap's check function.
 * :param name: The page's name for the check lines.
 * :param taps: True to check the size of every control.
 * :return: A promise of {overflow, safe, small}.
 */
export async function phoneChecks(page, check, name, { taps = false } = {}) {
  const send = (method, params = {}) => page.browser.send(method, params, page.sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await pause(500);
  const seen = await page.eval(`(() => {
    const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const words = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (node.parentElement.closest("script, style, noscript, [data-verbatim]")) continue;
      words.push(node.textContent);
    }
    const text = words.join(" ") + " " + document.title + " " + (document.querySelector('meta[name="description"]')?.content ?? "");
    const safe = text.match(/[^.\\n]{0,40}\\bsafe\\b[^.\\n]{0,40}/gi) ?? [];
    const small = [...document.querySelectorAll("button, select, summary, input:not([type=hidden]), textarea, a")]
      .filter((el) => el.checkVisibility() && !(el.tagName === "A" && el.closest("p, li:not(nav li), dd, td")))
      .map((el) => [el, el.getBoundingClientRect()])
      .filter(([, r]) => r.width > 0 && (r.width < 24 || r.height < 24))
      .map(([el, r]) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + " " + (el.textContent || el.value || el.type).trim().slice(0, 20) + " " + Math.round(r.width) + "x" + Math.round(r.height));
    return { overflow, safe, small };
  })()`);
  check(seen.overflow <= 0, `${name}: at 390px wide nothing scrolls sideways`, seen.overflow);
  check(seen.safe.length === 0, `${name}: the page never calls food safe`, seen.safe.slice(0, 5));
  if (taps) check(seen.small.length === 0, `${name}: every control is at least 24px for a thumb`, seen.small.slice(0, 8));
  await send("Emulation.clearDeviceMetricsOverride");
  await pause(200);
  return seen;
}
