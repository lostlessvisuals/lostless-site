const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

// Run the real loader with controllable media promises and observer delivery.
// No browser timing or network speed is needed to reproduce the race conditions.
const script = readFileSync(`${__dirname}/../assets/js/homepage-media.js`, 'utf8');
class Element {
  constructor(tag) {
    this.tag = tag;
    this.dataset = {};
    this.attrs = {};
    this.listeners = new Map();
    this.children = [];
    this.classes = new Set();
    this.classList = {
      add: (...names) => names.forEach(n => this.classes.add(n)),
      remove: (...names) => names.forEach(n => this.classes.delete(n)),
      contains: n => this.classes.has(n),
    };
  }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(name, fn) {
    const list = this.listeners.get(name) || [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  emit(name, event = {}) {
    for (const fn of this.listeners.get(name) || []) fn({ stopPropagation() {}, preventDefault() {}, ...event });
  }
  appendChild(child) {
    if (child.parent) child.parent.children = child.parent.children.filter(c => c !== child);
    this.children.push(child);
    child.parent = this;
  }
  get parentElement() { return this.parent; }
  before(node) {
    node.parent = this.parent;
    this.parent.children.splice(this.parent.children.indexOf(this), 0, node);
  }
  remove() { this.parent.children = this.parent.children.filter(c => c !== this); }
  matches(tag) { return this.tag === tag; }
  closest(selector) {
    if (selector === '.gallery-item') return this.parent?.classList.contains('gallery-item') ? this.parent : null;
    return this.hasAttribute('data-playback-toggle') || this.hasAttribute('data-autoplay-video') ? this : null;
  }
  querySelectorAll(selector) {
    return this.children.filter(c => selector.startsWith(c.tag));
  }
  decode() { return Promise.resolve(); }
}

function fixture({ reducedMotion = false, coarse = false, togglePlayback = false, nativeControls = false, gallery = false } = {}) {
  const main = new Element('main');
  const container = new Element('div');
  const video = new Element('video');
  const document = new Element('document');
  document.hidden = false;
  document.createElement = tag => new Element(tag);
  document.querySelector = selector => selector === 'main' ? main : null;
  main.querySelectorAll = selector => selector === 'video' ? [video] : [];
  if (gallery) container.classList.add('gallery-item');
  container.appendChild(video);
  if (togglePlayback) video.setAttribute('data-playback-toggle', '');
  else if (!gallery || nativeControls) video.setAttribute('data-autoplay-video', '');
  if (nativeControls) {
    video.setAttribute('controls', '');
    video.controls = true;
  }
  video.dataset.poster = '/poster.jpg';
  Object.defineProperty(video, 'poster', { get: () => video.getAttribute('poster') });
  video.querySelector = () => video.children.find(source => source.type === 'video/mp4');
  video.setAttribute('aria-label', 'Sample clip');
  video.paused = true;
  video.loop = false;
  video.readyState = 0;
  video.isConnected = true;
  let rect = { top: 850, bottom: 950, left: 0, right: 100, width: 100, height: 100 };
  video.getBoundingClientRect = () => rect;
  video.loads = 0;
  video.load = () => {
    video.autoplayAtLoad = video.autoplay;
    video.loads++;
    video.readyState = 0;
    video.emit('loadstart');
  };
  video.pause = () => { video.paused = true; video.emit('pause'); };
  const attempts = [];
  video.play = () => new Promise((resolve, reject) => attempts.push({
    resolve: () => { video.paused = false; video.emit('playing'); resolve(); }, reject,
  }));
  for (const type of ['video/webm', 'video/mp4']) {
    const source = new Element('source');
    source.type = type;
    source.dataset.src = `/${type.split('/')[1]}`;
    video.appendChild(source);
  }
  const observers = [];
  const timers = new Map();
  let timerId = 0;
  class Observer {
    constructor(callback, options) { this.callback = callback; this.options = options; observers.push(this); }
    observe() {}
    unobserve() {}
    enter() { this.callback([{ target: video, isIntersecting: true }]); }
    exit() { this.callback([{ target: video, isIntersecting: false }]); }
  }
  vm.runInNewContext(script, {
    document,
    window: { innerHeight: 800, innerWidth: 400,
      matchMedia: q => ({ matches: q.includes('reduced-motion') ? reducedMotion : coarse }) },
    requestAnimationFrame: fn => fn(),
    setTimeout: fn => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: id => timers.delete(id),
    IntersectionObserver: Observer,
    MutationObserver: class { observe() {} },
  });
  const button = container.children.find(c => c.tag === 'button');
  const poster = container.children.find(c => c.tag === 'img');
  return { video, button, poster, attempts, document, container,
    flushTimers() { for (const [id, fn] of timers) { timers.delete(id); fn(); } },
    near: observers.find(o => o.options.rootMargin === '100px 0px'),
    visible: observers.find(o => o.options.rootMargin === '0px'),
    onscreen() { rect = { ...rect, top: 100, bottom: 200 }; },
    offscreen() { rect = { ...rect, top: 1000, bottom: 1100 }; },
    ready() { video.readyState = 2; video.emit('loadeddata'); video.emit('canplay'); },
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('nearby media preloads but only visible media starts; listeners do not accumulate', () => {
  const f = fixture();
  f.near.enter();
  f.ready();
  assert.equal(f.video.autoplay, false);
  assert.equal(f.video.loads, 1);
  assert.equal(f.attempts.length, 0);
  f.onscreen();
  for (let i = 0; i < 5; i++) f.visible.enter();
  assert.equal(f.video.autoplay, true);
  assert.equal(f.video.defaultMuted, true);
  assert.equal(f.video.muted, true);
  assert.equal(f.video.playsInline, true);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.video.listeners.get('loadeddata').length, 1);
});

test('data arriving after viewport exit does not start playback', () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  f.offscreen(); f.visible.exit();
  f.ready();
  assert.equal(f.attempts.length, 1);
  assert.equal(f.video.paused, true);
  assert.equal(f.video.autoplay, false);
});

test('visible playback starts loading even when preload none has provided no data', () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  assert.equal(f.video.readyState, 0);
  assert.equal(f.attempts.length, 1);
});

test('mobile lazy sources are attached with native autoplay and MP4 first', () => {
  const f = fixture({ coarse: true });
  f.near.enter();
  assert.equal(f.video.getAttribute('poster'), '/poster.jpg');
  assert.equal(f.video.loads, 0);
  f.onscreen(); f.visible.enter();
  assert.equal(f.video.autoplayAtLoad, true);
  assert.equal(f.video.children[0].type, 'video/mp4');
  assert.equal(f.attempts.length, 1);
});

test('autoplay previews keep native controls and respect a manual pause on re-entry', async () => {
  const f = fixture({ nativeControls: true });
  f.onscreen(); f.visible.enter();
  assert.equal(f.video.controls, true);
  assert.equal(f.video.loop, false);
  assert.equal(f.video.muted, true);
  f.attempts[0].resolve(); await settle();
  f.video.pause();
  f.offscreen(); f.visible.exit();
  f.onscreen(); f.visible.enter();
  assert.equal(f.attempts.length, 1);

  f.video.paused = false;
  f.video.emit('play');
  f.video.emit('playing');
  assert.equal(f.video.paused, false);
  f.offscreen(); f.visible.exit();
  f.onscreen(); f.visible.enter();
  assert.equal(f.attempts.length, 2);
});

test('late play completion is stopped after exit and can resume on re-entry', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter(); f.ready();
  f.offscreen(); f.visible.exit();
  f.attempts[0].resolve(); await settle();
  assert.equal(f.video.paused, true);
  f.onscreen(); f.visible.enter();
  assert.equal(f.attempts.length, 2);
});

test('blocked mobile autoplay recovers on a page touch without any overlay button', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  assert.equal(f.poster, undefined);
  f.ready();
  f.attempts[0].reject({ name: 'NotAllowedError' }); await settle();
  assert.equal(f.button, undefined);
  assert.equal(f.video.getAttribute('aria-label'), 'Play: Sample clip');
  f.visible.enter(); f.video.emit('canplay');
  assert.equal(f.attempts.length, 1);
  f.document.emit('touchend');
  assert.equal(f.attempts.length, 2);
  f.attempts[1].resolve(); await settle();
  assert.equal(f.video.paused, false);
  assert.equal(f.video.getAttribute('role'), null);
  assert.equal(f.video.getAttribute('aria-label'), 'Sample clip');
});

test('one tap on toggleable artwork recovers blocked autoplay without toggling back to pause', async () => {
  const f = fixture({ coarse: true, togglePlayback: true });
  f.onscreen(); f.visible.enter();
  f.attempts[0].reject({ name: 'NotAllowedError' }); await settle();
  assert.equal(f.video.getAttribute('aria-label'), 'Play: Sample clip');

  f.document.emit('touchend', { target: f.video });
  assert.equal(f.attempts.length, 1, 'the document must leave this tap to the video click');
  f.video.emit('click');
  assert.equal(f.attempts.length, 2);
  f.attempts[1].resolve(); await settle();
  assert.equal(f.video.paused, false);
  assert.equal(f.video.getAttribute('aria-label'), 'Pause: Sample clip');
});

test('video error keeps the native poster visible and Retry reloads existing sources', async () => {
  const f = fixture();
  f.near.enter(); f.onscreen();
  f.video.emit('error');
  assert.equal(f.button, undefined);
  assert.equal(f.video.getAttribute('aria-label'), 'Retry: Sample clip');
  assert.equal(f.video.getAttribute('poster'), '/poster.jpg');
  assert.equal(f.video.classList.contains('is-loaded'), true);
  f.video.emit('keydown', { key: 'Enter' });
  assert.equal(f.video.loads, 2);
  assert.equal(f.attempts.length, 1);
  f.ready(); f.attempts[0].resolve(); await settle();
  assert.equal(f.video.getAttribute('role'), null);
});

test('all source failures allow recovery on the artwork, but a single format failure allows fallback', () => {
  const f = fixture();
  f.near.enter();
  f.video.networkState = 3;
  f.video.children[0].emit('error');
  assert.equal(f.video.getAttribute('aria-label'), 'Sample clip');
  f.video.children[1].emit('error');
  f.flushTimers();
  assert.equal(f.video.getAttribute('aria-label'), 'Retry: Sample clip');
});

test('empty lazy sources cannot report a failure before loading begins', () => {
  const f = fixture();
  f.video.networkState = 3;
  f.video.emit('loadstart');
  f.video.children.forEach(s => s.emit('error'));
  f.video.emit('error');
  f.flushTimers();
  assert.equal(f.video.getAttribute('aria-label'), 'Sample clip');
});

test('source errors from replaced candidates do not override usable media', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  f.video.networkState = 2;
  f.video.children.forEach(s => s.emit('error'));
  f.ready(); f.attempts[0].resolve(); await settle();
  assert.equal(f.video.getAttribute('role'), null);
  assert.equal(f.video.classList.contains('is-loaded'), true);
});

test('backgrounding cancels playback and stale rejection cannot block foreground resume', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter(); f.ready();
  f.document.hidden = true; f.document.emit('visibilitychange');
  f.attempts[0].reject({ name: 'AbortError' }); await settle();
  f.ready();
  assert.equal(f.attempts.length, 1);
  f.document.hidden = false; f.document.emit('visibilitychange');
  assert.equal(f.attempts.length, 2);
  f.attempts[1].resolve(); await settle();
  f.document.hidden = true; f.document.emit('visibilitychange');
  assert.equal(f.video.paused, true);
});

test('normal loading, playback, and offscreen pausing never show controls', async () => {
  const f = fixture();
  assert.equal(f.button, undefined);
  f.onscreen(); f.visible.enter(); f.ready();
  assert.equal(f.video.getAttribute('role'), null);
  f.attempts[0].resolve(); await settle();
  assert.equal(f.video.getAttribute('role'), null);
  f.video.emit('click');
  assert.equal(f.video.paused, false);
  f.offscreen(); f.visible.exit();
  assert.equal(f.video.paused, true);
  assert.equal(f.video.getAttribute('role'), null);
});

test('reduced motion shows the native poster and defers video until a gesture', async () => {
  const f = fixture({ reducedMotion: true, coarse: true });
  f.onscreen(); f.near.enter(); f.visible.enter();
  assert.equal(f.attempts.length, 0);
  assert.equal(f.button, undefined);
  assert.equal(f.video.getAttribute('role'), 'button');
  assert.equal(f.video.autoplay, false);
  assert.equal(f.video.loop, false);
  assert.equal(f.video.getAttribute('poster'), '/poster.jpg');
  assert.equal(f.video.classList.contains('is-loaded'), true);
  assert.equal(f.video.loads, 0);
  assert.ok(f.video.children.every(source => !source.src));
  f.document.emit('touchend');
  assert.equal(f.attempts.length, 0, 'page gestures must respect reduced motion');
  f.video.emit('click');
  assert.equal(f.attempts.length, 1);
  assert.equal(f.video.children[0].type, 'video/mp4');
  f.ready(); f.attempts[0].resolve(); await settle();
  assert.equal(f.video.getAttribute('role'), null);
  f.video.paused = true; f.video.emit('ended'); f.visible.enter();
  assert.equal(f.attempts.length, 1);
  assert.equal(f.video.getAttribute('role'), 'button');
});

test('video cards lazy-load the native poster without a separate image layer', () => {
  const f = fixture();
  assert.equal(f.video.getAttribute('poster'), null, 'offscreen cards stay lazy');
  assert.equal(f.video.classList.contains('is-loaded'), false);
  f.onscreen(); f.visible.enter();
  assert.equal(f.poster, undefined, 'a still-image overlay must not show underneath the video');
  assert.equal(f.video.getAttribute('poster'), '/poster.jpg');
  assert.equal(f.video.classList.contains('is-loaded'), true);
  f.video.readyState = 1; f.video.emit('canplay');
  assert.equal(f.video.classList.contains('is-loaded'), true);
  f.ready();
  assert.equal(f.video.classList.contains('is-loaded'), true);
  f.video.emit('error');
  assert.equal(f.video.classList.contains('is-loaded'), true);
  assert.equal(f.video.getAttribute('aria-label'), 'Retry: Sample clip');
});

test('an interrupted load does not permanently block automatic playback', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  f.attempts[0].reject({ name: 'AbortError' }); await settle();
  f.ready();
  assert.equal(f.attempts.length, 2);
  f.attempts[1].resolve(); await settle();
  assert.equal(f.video.paused, false);
});

test('native autoplay can recover after an earlier rejected play request', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  f.attempts[0].reject({ name: 'NotAllowedError' }); await settle();
  f.ready();
  assert.equal(f.video.autoplay, true);
  assert.equal(f.attempts.length, 1);
  f.video.paused = false;
  f.video.emit('playing');
  assert.equal(f.video.paused, false);
  assert.equal(f.video.getAttribute('role'), null);
});

test('page gestures do not start blocked videos outside the viewport', async () => {
  const f = fixture();
  f.onscreen(); f.visible.enter();
  f.attempts[0].reject({ name: 'NotAllowedError' }); await settle();
  f.offscreen(); f.visible.exit();
  f.document.emit('touchend');
  assert.equal(f.attempts.length, 1);
  f.onscreen(); f.visible.enter();
  f.document.emit('click');
  assert.equal(f.attempts.length, 2);
});

test('gallery markup has no selectable artwork or dialog', () => {
  const page = readFileSync(`${__dirname}/../index.html`, 'utf8');
  const gallery = page.match(/<section class="gallery-grid[^>]*>[^]*?<\/section>/)[0];
  assert.doesNotMatch(page, /<dialog\b/);
  assert.doesNotMatch(gallery, /<(?:a|button)\b|\s(?:controls|tabindex|data-playback-toggle)\b/);
});

test('gallery clips loop inline without exposing playback or enlarge actions', async () => {
  const f = fixture({ gallery: true, coarse: true });
  f.onscreen(); f.visible.enter();
  f.attempts[0].resolve(); await settle();
  assert.equal(f.container.children.length, 1);
  assert.equal(f.container.children[0], f.video);
  assert.equal(f.video.muted, true);
  assert.equal(f.video.loop, true);
  assert.equal(f.video.controls, false);
  assert.equal(f.video.listeners.has('click'), false);
  assert.equal(f.video.listeners.has('keydown'), false);
  f.video.emit('click');
  assert.equal(f.video.paused, false);
  assert.equal(f.attempts.length, 1);
});

test('blocked gallery autoplay has a passive motion preview and recovers on a page gesture', async () => {
  const f = fixture({ gallery: true, coarse: true });
  f.video.dataset.motionPreview = '/motion.webp';
  f.onscreen(); f.visible.enter();
  f.attempts[0].reject({ name: 'NotAllowedError' }); await settle();
  assert.equal(f.video.getAttribute('role'), null);
  assert.equal(f.video.getAttribute('tabindex'), null);
  const surface = f.video.parentElement;
  assert.equal(surface.children[1].tag, 'picture');
  assert.equal(surface.children[1].children[0].srcset, '/motion.webp');
  assert.equal(f.container.children.length, 1);
  f.document.emit('touchend', { target: f.container });
  f.attempts[1].resolve(); await settle();
  assert.equal(f.video.paused, false);
  assert.equal(surface.children.length, 1);
});

test('reduced motion leaves gallery posters static and non-interactive', () => {
  const f = fixture({ gallery: true, reducedMotion: true });
  f.onscreen(); f.near.enter(); f.visible.enter();
  f.video.emit('click');
  f.video.emit('keydown', { key: 'Enter' });
  f.document.emit('touchend');
  assert.equal(f.attempts.length, 0);
  assert.equal(f.video.getAttribute('poster'), '/poster.jpg');
  assert.equal(f.video.getAttribute('role'), null);
  assert.equal(f.video.getAttribute('tabindex'), null);
});
