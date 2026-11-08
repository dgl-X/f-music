import assert from 'node:assert/strict';
import test from 'node:test';
import { setupExpandedPlayer } from '../public/expanded-player.js';

class Element extends EventTarget {
  constructor(doc) {
    super(); this.doc = doc; this.attrs = new Map(); this.children = [];
    this.classes = new Set(); this.classList = {
      add:value => this.classes.add(value), remove:value => this.classes.delete(value),
      contains:value => this.classes.has(value),
    };
    this.style = { overflow:'auto', setProperty:(key,value) => { this.style[key] = value; } };
    this.isConnected = true;
  }
  setAttribute(key,value) { this.attrs.set(key,value); }
  removeAttribute(key) { this.attrs.delete(key); }
  append(...nodes) { this.children.push(...nodes); }
  remove() { this.isConnected = false; }
  focus() { this.doc.activeElement = this; }
  querySelector() { return null; }
  querySelectorAll() { return this.children.filter(node => node.isConnected); }
  getClientRects() { return [{}]; }
}

function harness() {
  const doc = new EventTarget();
  doc.createElement = () => new Element(doc);
  doc.body = new Element(doc); doc.documentElement = new Element(doc);
  const root = new Element(doc), cover = new Element(doc), shell = { inert:false }, queuePanel = new Element(doc);
  root.classList.add('active'); cover.style.backgroundImage = 'url("/cover")';
  doc.activeElement = cover;
  let disconnected = false;
  const old = globalThis.MutationObserver;
  globalThis.MutationObserver = class { observe() {} disconnect() { disconnected = true; } };
  let controller;
  try { controller = setupExpandedPlayer({root,cover,shell,queuePanel,document:doc}); }
  finally { globalThis.MutationObserver = old; }
  return {doc,root,cover,shell,queuePanel,controller,disconnected:() => disconnected};
}

test('expanded player changes only presentation and restores focus and scroll on close', () => {
  const {doc,root,cover,shell,controller} = harness();
  const existingControls = root.children.slice();
  controller.open(); controller.open();
  assert.equal(root.classList.contains('expanded'), true);
  assert.equal(shell.inert, true);
  assert.equal(doc.body.style.overflow, 'hidden');
  assert.equal(root.style['--expanded-cover'], 'url("/cover")');
  assert.equal(root.attrs.get('aria-modal'), 'true');
  assert.deepEqual(root.children, existingControls);
  controller.close();
  assert.equal(root.classList.contains('expanded'), false);
  assert.equal(shell.inert, false);
  assert.equal(doc.body.style.overflow, 'auto');
  assert.equal(doc.activeElement, cover);
  controller.destroy();
});

test('Escape closes the expanded player and teardown releases observers and listeners', () => {
  const {doc,root,cover,controller,disconnected} = harness();
  cover.dispatchEvent(new Event('click'));
  assert.equal(root.classList.contains('expanded'), true);
  const event = new Event('keydown', {cancelable:true});
  event.key = 'Escape'; doc.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(root.classList.contains('expanded'), false);
  controller.open(); controller.destroy();
  assert.equal(disconnected(), true);
  assert.equal(doc.body.style.overflow, 'auto');
  cover.dispatchEvent(new Event('click'));
  assert.equal(root.classList.contains('expanded'), false);
});

test('inactive player cannot open and prior inert state is preserved', () => {
  const {root,shell,controller} = harness();
  root.classList.remove('active'); controller.open();
  assert.equal(root.classList.contains('expanded'), false);
  root.classList.add('active'); shell.inert = true;
  controller.open(); controller.close();
  assert.equal(shell.inert, true);
  controller.destroy();
});
