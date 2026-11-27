// The load fallback: the inline script at the top of index.html. If app.js
// hasn't drawn the page (no #app > header) after 10 s, or a script fails
// first, it puts «بارگذاری سایت کامل نشد…» with «تلاش دوباره» and the shop's
// message links inside #app; it goes as soon as the app draws. Seen in
// Instagram's in-app browser: only the beige page and the eNamad badge while
// app.js hadn't loaded. Runs the real script from index.html in a bare VM
// context with a small fake DOM (no jsdom in this project) — nothing else
// is defined there, so it can't lean on app.js, data.js or styles.css.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (rel) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8');
const html = read('index.html');
const appSrc = read('app.js');
const dataSrc = read('data.js');

const firstScript = html.match(/<script\b([^>]*)>([\s\S]*?)<\/script>/);
const fallbackJs = firstScript[2];
const WAIT_MS = Number(fallbackJs.match(/var WAIT_MS = (\d+);/)[1]);
const MESSAGE = 'بارگذاری سایت کامل نشد. لطفاً صفحه را دوباره باز کنید یا از طریق مرورگر سافاری/کروم وارد شوید.';

/* ---- A small fake DOM ---------------------------------------------------- */

class Text {
  constructor(data) { this.nodeType = 3; this.data = String(data); this.parentNode = null; }
  get textContent() { return this.data; }
}

class El {
  constructor(tag, doc) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = {};
    this.style = { cssText: '' };
    this.doc = doc;
  }
  get firstChild() { return this.childNodes[0] || null; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i === -1) this.childNodes.push(c); else this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    this.doc.mutated(this);
    return c;
  }
  removeChild(c) {
    this.childNodes.splice(this.childNodes.indexOf(c), 1);
    c.parentNode = null;
    this.doc.mutated(this);
    return c;
  }
  /** Enough of innerHTML for render(): every top-level tag becomes an element. */
  set innerHTML(markup) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [...markup.matchAll(/<([a-z]+)[^>]*>[\s\S]*?<\/\1>/g)].map((m) => {
      const el = new El(m[1], this.doc);
      el.parentNode = this;
      return el;
    });
    this.doc.mutated(this);
  }
  descendants() { return this.children.flatMap((c) => [c, ...c.descendants()]); }
}

function page({ withApp = true } = {}) {
  const timers = [];
  const listeners = { window: {}, document: {} };
  const observers = [];
  let reloads = 0;
  const document = {
    mutated(target) {
      for (const o of observers) if (o.target === target && o.active) o.cb([{ type: 'childList', target }]);
    },
    createElement: (tag) => new El(tag, document),
    createTextNode: (s) => new Text(s),
    getElementById: (id) => (id === 'app' ? app : null),
    querySelector(sel) {
      assert.equal(sel, '#app > header', 'the fallback only ever looks for the drawn header');
      return (app && app.children.find((c) => c.tagName === 'HEADER')) || null;
    },
    addEventListener: (type, fn) => (listeners.document[type] ||= []).push(fn),
  };
  let app = null;
  const body = () => {
    app = new El('div', document);
    app.id = 'app';
    // The static eNamad copy that index.html ships inside #app.
    app.appendChild(new El('div', document));
  };
  if (withApp) body();

  const ctx = {
    document,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    location: { reload: () => reloads++ },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.active = false; observers.push(this); }
      observe(target, opts) { assert.equal(opts.childList, true); this.target = target; this.active = true; }
      disconnect() { this.active = false; }
    },
  };
  ctx.window = ctx;
  ctx.addEventListener = (type, fn, capture) => (listeners.window[type] ||= []).push({ fn, capture: !!capture });
  vm.createContext(ctx);
  vm.runInContext(fallbackJs, ctx);

  const box = () => (app ? app.descendants().find((e) => e.id === 'load-fallback') || null : null);
  return {
    // The script's own window (vm hands it a proxy of ctx, not ctx): the
    // target of a runtime error event.
    win: vm.runInContext('window', ctx),
    get app() { return app; },
    box,
    timers,
    observers,
    reloads: () => reloads,
    runTimers: () => timers.splice(0).forEach((t) => t.fn()),
    fire: (type, event) => (listeners.window[type] || []).forEach((l) => l.fn(event)),
    parseBody() { body(); (listeners.document.DOMContentLoaded || []).forEach((fn) => fn()); },
    /** What app.js's first render() does: replace #app with the header and the rest. */
    draw() { app.innerHTML = '<header class="site-header"></header><main></main><footer></footer>'; },
  };
}

/* ---- When it shows ------------------------------------------------------- */

test('nothing shows before the timeout; after it the message is first in #app, above the eNamad copy', () => {
  const p = page();
  assert.equal(WAIT_MS, 10000);
  assert.deepEqual(p.timers.map((t) => t.ms), [WAIT_MS]);
  assert.equal(p.box(), null);
  p.runTimers();
  const b = p.box();
  assert.ok(b);
  assert.equal(p.app.firstChild, b);
  assert.equal(p.app.childNodes.length, 2, 'the static eNamad copy stays');
  assert.equal(b.getAttribute('role'), 'alert');
});

test('the message, the retry button and the three links — no phone number as visible text', () => {
  const p = page();
  p.runTimers();
  const b = p.box();
  const els = b.descendants();
  assert.equal(els.find((e) => e.tagName === 'P').textContent, MESSAGE);
  const btn = els.find((e) => e.tagName === 'BUTTON');
  assert.equal(btn.textContent, 'تلاش دوباره');
  btn.onclick();
  assert.equal(p.reloads(), 1);
  const links = els.filter((e) => e.tagName === 'A');
  assert.deepEqual(links.map((a) => a.textContent), ['اینستاگرام', 'واتس‌اپ', 'تلگرام']);
  for (const a of links) {
    assert.equal(a.target, '_blank');
    assert.equal(a.rel, 'noopener');
  }
  assert.doesNotMatch(b.textContent, /[0-9۰-۹٠-٩]/, 'no digits anywhere in the visible text');
});

test('the links are the ones the rest of the site builds from data.js', () => {
  const site = new Function(
    `${dataSrc}
     ${appSrc.match(/const FA_DIGITS = [^\n]*\n/)[0]}
     ${appSrc.match(/const AR_DIGITS = [^\n]*\n/)[0]}
     ${appSrc.match(/function toLatinDigits\([\s\S]*?\n}\n/)[0]}
     ${appSrc.match(/function phoneIntl\([\s\S]*?\n}\n/)[0]}
     ${appSrc.match(/function messageOnlyWhatsAppHref\([\s\S]*?\n}\n/)[0]}
     ${appSrc.match(/function telegramHref\([\s\S]*?\n}\n/)[0]}
     return [COPY.instagramUrl, messageOnlyWhatsAppHref(), telegramHref()];`
  )();
  assert.ok(site.every(Boolean), 'each link is set in data.js');
  const p = page();
  p.runTimers();
  assert.deepEqual(p.box().descendants().filter((e) => e.tagName === 'A').map((a) => a.href), site);
});

test('a script error before the draw shows it at once', () => {
  const p = page();
  p.fire('error', { target: p.win }); // a runtime error: the event's target is the window
  assert.ok(p.box());
});

test('a <script src> that fails to load shows it at once; a failed image (the eNamad badge) does not', () => {
  const img = page();
  img.fire('error', { target: { tagName: 'IMG' } });
  assert.equal(img.box(), null);
  const s = page();
  s.fire('error', { target: { tagName: 'SCRIPT' } });
  assert.ok(s.box());
});

test('the error listener is on the capture phase (load errors of elements do not bubble)', () => {
  assert.match(fallbackJs, /window\.addEventListener\('error', function \(e\) \{[\s\S]*?\}, true\);/);
});

test('an unhandled rejection before the draw shows it', () => {
  const p = page();
  p.fire('unhandledrejection', {});
  assert.ok(p.box());
});

test('it shows once, however many errors follow', () => {
  const p = page();
  p.fire('error', { target: p.win });
  p.fire('unhandledrejection', {});
  p.runTimers();
  assert.equal(p.app.descendants().filter((e) => e.id === 'load-fallback').length, 1);
});

test('an error before <body> exists waits for it, then shows', () => {
  const p = page({ withApp: false });
  p.fire('error', { target: p.win });
  assert.equal(p.box(), null);
  p.parseBody();
  assert.ok(p.box());
});

/* ---- When it doesn't, and when it goes ------------------------------------ */

test('the app drew in time: no message after the timeout, nor for later errors', () => {
  const p = page();
  p.draw();
  p.runTimers();
  p.fire('error', { target: p.win });
  p.fire('unhandledrejection', {});
  assert.equal(p.box(), null);
});

test('it disappears when the app draws (render() replacing #app)', () => {
  const p = page();
  p.runTimers();
  assert.ok(p.box());
  p.draw();
  assert.equal(p.box(), null);
  assert.ok(p.app.children.some((c) => c.tagName === 'HEADER'));
});

test('it disappears when a header appears some other way, and the observer then stops', () => {
  const p = page();
  p.runTimers();
  const header = new El('header', p.app.doc);
  p.app.appendChild(header);
  assert.equal(p.box(), null);
  assert.equal(p.observers[0].active, false);
});

test("app.js's first render() replaces all of #app (so nothing it didn't draw is left)", () => {
  const render = appSrc.match(/\nfunction render\(\) \{[\s\S]*?\n}\n/)[0];
  // The only path that keeps old nodes needs an existing header.
  assert.match(render, /if \(head && box && chrome === lastChrome\) \{/);
  assert.match(render, /\} else \{[\s\S]*?app\.innerHTML = chrome \+ rest;/);
});

/* ---- No dependencies ---------------------------------------------------- */

test('it is the first script in index.html, inline, before the stylesheet and every other script', () => {
  assert.doesNotMatch(firstScript[1], /\bsrc=/);
  const at = html.indexOf(firstScript[0]);
  assert.ok(at < html.indexOf('<link rel="stylesheet"'));
  assert.ok(at < html.indexOf('<script src='));
  assert.ok(html.indexOf('<meta charset="utf-8">') < at, 'charset stays first');
  assert.ok(html.indexOf('<meta charset="utf-8">') < 1024);
});

test('it loads nothing, sends nothing, and links only to the three message links', () => {
  assert.doesNotMatch(
    fallbackJs,
    /\b(fetch|XMLHttpRequest|sendBeacon|import|WebSocket|EventSource|localStorage|sessionStorage|eval)\b|new Image|createElement\('(script|link|img|iframe)'\)|\.src\s*=/
  );
  const urls = fallbackJs.match(/https?:\/\/[^'"\s]+/g);
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => /^https:\/\/(www\.instagram\.com|wa\.me|t\.me)\//.test(u)), urls.join(' '));
});

test('it is plain ES5, so even a very old WebView parses it', () => {
  const code = fallbackJs
    .replace(/\/\*[\s\S]*?\*\//g, '') // block comments (one has an apostrophe)
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''") // then strings (the URLs hold //)
    .replace(/\/\/[^\n]*/g, ''); // then line comments
  assert.doesNotMatch(code, /=>|`|\.\.\.|\b(let|const|class|async|await)\b|\?\.|\?\?/);
  new vm.Script(fallbackJs); // and it parses
});
