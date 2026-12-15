import test from 'node:test';
import assert from 'node:assert/strict';
import { createZenController } from '../../frontend/js/components/zen.js';

class ClassList {
  values = new Set();
  add(...names) { names.forEach((name) => this.values.add(name)); }
  remove(...names) { names.forEach((name) => this.values.delete(name)); }
  contains(name) { return this.values.has(name); }
  toggle(name, force) {
    const next = force === undefined ? !this.contains(name) : Boolean(force);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class Target {
  listeners = new Map();
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((entry) => entry !== fn));
  }
  dispatch(type, event = {}) {
    (this.listeners.get(type) || []).forEach((fn) => fn({ type, ...event }));
  }
}

function makeController() {
  const timers = new Map();
  let timerId = 0;
  const doc = new Target();
  doc.documentElement = new Target();
  doc.documentElement.classList = new ClassList();
  doc.body = { append: (node) => { node.isConnected = true; doc.hotzone = node; } };
  doc.createElement = () => {
    const node = new Target();
    node.classList = new ClassList();
    node.setAttribute = () => {};
    node.remove = () => { node.isConnected = false; };
    return node;
  };
  doc.querySelector = () => null;
  doc.fullscreenElement = null;
  const win = {
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const controller = createZenController({ doc, win });
  return { controller, doc, timers };
}

test('Zen enters, reveals from the edge, pins, and cleans up', () => {
  const { controller, doc } = makeController();
  const states = [];
  const unsubscribe = controller.subscribeZen((state) => states.push(state));

  controller.enterZen();
  assert.equal(controller.isZen(), true);
  assert.equal(doc.documentElement.classList.contains('zen'), true);
  assert.equal(doc.hotzone.className, 'zen-hotzone');
  controller.pinZen(true);
  assert.equal(doc.documentElement.classList.contains('zen-pinned'), true);
  controller.exitZen();

  assert.equal(doc.documentElement.classList.contains('zen'), false);
  assert.equal(doc.documentElement.classList.contains('zen-pinned'), false);
  assert.equal(controller.isZen(), false);
  assert.equal(states.at(-1).active, false);
  unsubscribe();
});

test('Zen hotkey toggles and the reveal edge auto-hides after 1.8 seconds', () => {
  const { controller, doc, timers } = makeController();
  let prevented = false;
  doc.dispatch('keydown', { altKey: true, key: 'z', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(controller.isZen(), true);
  doc.dispatch('keydown', { altKey: true, key: 'z', preventDefault: () => { prevented = true; } });
  assert.equal(controller.isZen(), false);

  controller.enterZen();
  doc.dispatch('pointermove', { clientY: 2, target: { closest: () => null } });
  assert.equal(doc.documentElement.classList.contains('zen-reveal'), true);
  doc.dispatch('pointermove', { clientY: 30, target: { closest: () => null } });
  const timer = [...timers.values()].at(-1);
  assert.equal(timer.ms, 1800);
  timer.fn();
  assert.equal(doc.documentElement.classList.contains('zen-reveal'), false);
  controller.exitZen();
});
