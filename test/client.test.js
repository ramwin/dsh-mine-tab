import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

/** Minimal React stand-in: elements are plain objects and hooks are callable. */
function createFakeReact() {
  let hooks = []
  let index = 0
  const effects = []
  function createElement(type, props, ...children) {
    return { type, props: props ?? {}, children }
  }
  function useState(initial) {
    const slot = index++
    if (!(slot in hooks)) hooks[slot] = typeof initial === 'function' ? initial() : initial
    return [hooks[slot], (next) => {
      hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next
    }]
  }
  function useRef(initial) {
    const slot = index++
    if (!(slot in hooks)) hooks[slot] = { current: initial }
    return hooks[slot]
  }
  function useEffect(fn) { effects.push(fn) }
  function useLayoutEffect() {}
  let idSeq = 0
  function useId() { idSeq += 1; return `dsh-mine-test-${idSeq}` }
  return {
    api: { createElement, useState, useRef, useEffect, useLayoutEffect, useId },
    effects,
    beginRender() { index = 0 },
    reset() { hooks = []; index = 0; effects.length = 0 },
  }
}

/** Load the browser bundle with a controllable ModuleLoader/document. */
function loadClient() {
  const react = createFakeReact()
  let definition
  const styleNodes = []
  const window = {
    __ModuleLoader__: {
      load(def) { definition = def },
    },
  }
  const document = {
    head: {
      appendChild(node) {
        node.parentNode = { removeChild(child) { styleNodes.splice(styleNodes.indexOf(child), 1) } }
        styleNodes.push(node)
      },
    },
    querySelector(selector) {
      if (selector.startsWith('style[data-plugin-css=')) return styleNodes.find(node => selector.includes(node.dataset?.pluginCss)) ?? null
      return null
    },
    createElement(tag) { return { tagName: tag, dataset: {}, textContent: '' } },
  }
  // Run in the test realm so objects created by the bundle pass deep equality.
  new Function('window', 'document', clientSource)(window, document)
  assert.ok(definition, 'client module registered')
  const api = definition.factory((name) => {
    if (name === 'react') return react.api
    throw new Error(`unexpected require(${name})`)
  })
  return { definition, api, react, styleNodes, document }
}

function makeEvent(type, seq, data, extra = {}) {
  return { type, seq, time: 1_800_000_000_000 + seq * 1000, data, ...extra }
}

/** Run one Definition over events the way the Conversation assembler does. */
function runDefinition(definition, events) {
  const groups = new Map()
  for (const event of events) {
    const handler = typeof definition.match === 'function'
      ? definition.match
      : definition.match[event.type]
    if (typeof handler !== 'function') continue
    const result = handler(event)
    if (result === null || result === undefined) continue
    const entries = groups.get(result.id) ?? []
    entries.push({ result, event })
    groups.set(result.id, entries)
  }
  const nodes = []
  for (const [id, entries] of groups) {
    entries.sort((left, right) => left.event.seq - right.event.seq)
    const key = `${definition.kind.length}:${definition.kind}${id}`
    const makeContext = (state) => ({
      key,
      kind: definition.kind,
      id,
      matches: entries.map(entry => ({ event: entry.event, role: entry.result.role })),
      start: entries[0],
      state,
      current: new Map(),
    })
    const startMatch = entries.find(entry => entry.result.role === 'start') ?? entries[0]
    let state = definition.start(
      makeContext(undefined),
      { event: startMatch.event, role: 'start', location: { kind: 'unresolved' } },
      { previous: () => undefined },
    )
    for (const entry of entries) {
      if (entry === startMatch) continue
      state = definition.update(makeContext(state), {
        event: entry.event,
        role: entry.result.role,
        location: { kind: 'unresolved' },
      })
    }
    const node = definition.buildViewNode(makeContext(state))
    if (node !== null && node !== undefined) nodes.push(node)
  }
  return nodes
}

function userMessage(seq, id, text, options = {}) {
  const content = []
  if (text !== null && text !== undefined) content.push({ type: 'text', text })
  for (const imageName of options.images ?? []) content.push({ type: 'image', attachment: { name: imageName } })
  for (const fileName of options.files ?? []) content.push({ type: 'file', attachment: { name: fileName } })
  const source = { kind: options.sourceKind ?? 'user' }
  if (typeof options.callId === 'string') source.callId = options.callId
  return makeEvent('user/message', seq, { id, role: 'user', source, content }, options.extra ?? { surfaceOp: 'append' })
}

function askCall(seq, callId, questions) {
  return makeEvent('tool/call', seq, {
    callId,
    name: 'ask_user_question',
    arguments: JSON.stringify({ questions }),
  })
}

function askResult(seq, callId, answers, extra = {}) {
  return makeEvent('tool/result', seq, {
    message: {
      role: 'tool',
      source: { kind: 'tool', callId },
      toolCallId: callId,
      content: [{ type: 'text', text: JSON.stringify({ answers }) }],
      isError: extra.isError === true,
    },
  }, { surfaceOp: 'append', ...extra.event })
}

function translate(key, vars = {}) {
  return Object.entries(vars).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), key)
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

function makeFakeContext(localeDict = { zh: {} }) {
  const registered = {
    events: [],
    views: [],
    slots: [],
    hooks: [],
    locales: [],
  }
  const cleanups = []
  let activeLocale = 'zh'
  const binding = {
    sessionId: 'session-1',
    eventSource: {
      revision: 1,
      getSnapshot() { return { revision: binding.eventSource.revision, entries: [] } },
      subscribe() { return () => {} },
    },
    session: {
      async loadOlder() {
        binding.eventSource.revision += 1
      },
    },
  }
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return () => {}
    },
    locale: {
      bind() {
        return (key, vars) => {
          const template = localeDict[activeLocale]?.[key] ?? key
          return translate(template, vars)
        }
      },
      register(ns, dicts) {
        registered.locales.push({ ns, dicts })
        return () => {}
      },
    },
    uiConversation: {
      events: {
        register(definition) {
          registered.events.push(definition)
          return () => {}
        },
      },
      views: {
        register(definition) {
          registered.views.push(definition)
          return () => {}
        },
      },
      binding() {
        return {
          target(targetName) {
            return {
              getSnapshot: () => ({ target: targetName }),
              subscribe: () => () => {},
            }
          },
        }
      },
    },
    uiSession: {
      provide(descriptor) {
        registered.hooks.push(descriptor)
        return () => {}
      },
    },
    slots: {
      inject(name, fn) {
        return fn()
      },
      register(options, component) {
        registered.slots.push({ options, component })
        return () => {}
      },
    },
    sessions: {
      binding(sessionId) { return sessionId === 'session-1' ? binding : undefined },
    },
    __binding: binding,
  }
  return { ctx, registered, cleanups, setLocale: (value) => { activeLocale = value }, binding }
}

test('registration adds the view tab, definitions, target, hook, locale, and styles', () => {
  const { api, document, styleNodes } = loadClient()
  const { ctx, registered, cleanups, setLocale, binding } = makeFakeContext({ zh: api.__test.ZH, en: api.__test.EN })
  const globalDocument = globalThis.document
  globalThis.document = document
  try {
    api.apply(ctx)
  } finally {
    globalThis.document = globalDocument
  }

  assert.deepEqual(registered.events.map(def => def.kind), [
    'mine-tab/user', 'mine-tab/question', 'mine-tab/approval', 'mine-tab/command', 'mine-tab/card',
  ])
  assert.ok(registered.events.every(def => def.target === 'mine'))
  assert.equal(registered.views.length, 1)
  assert.equal(registered.views[0].target, 'mine')
  assert.ok(registered.views[0].create() instanceof api.__test.MineSnapshotBuilder)

  assert.equal(registered.slots.length, 1)
  const slot = registered.slots[0]
  assert.equal(slot.options.name, 'conversation.view')
  assert.equal(slot.options.id, 'mine')
  assert.ok(slot.options.order > 10, 'order places Mine to the right of Trajectory (10)')
  assert.equal(slot.options.locale, 'dsh-mine-tab')
  assert.equal(slot.component, api.__test.MineView)
  assert.equal(typeof slot.options.label, 'function')
  assert.equal(slot.options.label(), '我的')
  setLocale('en')
  assert.equal(slot.options.label(), 'Mine')

  assert.equal(registered.locales.length, 1)
  assert.equal(registered.locales[0].ns, 'dsh-mine-tab')
  assert.equal(registered.locales[0].dicts.zh, api.__test.ZH)
  assert.equal(registered.locales[0].dicts.en, api.__test.EN)

  assert.equal(registered.hooks.length, 1)
  assert.deepEqual(registered.hooks[0].hooks, ['mineTab'])
  const resolved = registered.hooks[0].resolve(binding)
  assert.ok(resolved.hooks.mineTab)
  assert.deepEqual(resolved.hooks.mineTab.getSnapshot(), { target: 'mine' })

  assert.equal(styleNodes.length, 1)
  assert.equal(cleanups.length >= 2, true)
  for (const cleanup of cleanups) cleanup()
  assert.equal(styleNodes.length, 0)
})

test('injected loadOlder reports whether the event window grew', async () => {
  const { api, document } = loadClient()
  const { ctx, registered, binding } = makeFakeContext({ zh: api.__test.ZH })
  const globalDocument = globalThis.document
  globalThis.document = document
  try {
    api.apply(ctx)
  } finally {
    globalThis.document = globalDocument
  }
  const injected = registered.slots[0].options.inject('session-1')
  const changed = await injected.loadOlder()
  assert.equal(changed, true)
  assert.equal(binding.eventSource.revision, 2)
  assert.throws(() => registered.slots[0].options.inject('missing'), /unavailable/)
})

// ---------------------------------------------------------------------------
// User messages
// ---------------------------------------------------------------------------

test('direct user messages include text, images, and files', () => {
  const { api } = loadClient()
  const definition = api.__test.userDefinition
  const events = [
    userMessage(10, 'm1', '  帮我开发一个插件\n第二行  ', { images: ['a.png', 'b.png'], files: ['notes.md'] }),
  ]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].anchorSeq, 10)
  assert.equal(nodes[0].target, 'mine')
  assert.equal(nodes[0].kind, 'mine-item')
  assert.deepEqual(nodes[0].data, {
    kind: 'user',
    seq: 10,
    time: events[0].time,
    text: '帮我开发一个插件\n第二行',
    imageCount: 2,
    imageNames: ['a.png', 'b.png'],
    files: ['notes.md'],
  })
})

test('non-user messages and replacement surface events are ignored', () => {
  const { api } = loadClient()
  const definition = api.__test.userDefinition
  const events = [
    userMessage(1, 'ctx', 'injected', { sourceKind: 'agent-instructions' }),
    userMessage(2, 'ctx2', 'time', { sourceKind: 'time-context' }),
    userMessage(3, 'old', 'replay', {
      sourceKind: 'user',
      extra: { surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 } },
    }),
    userMessage(4, 'empty', '   '),
    userMessage(5, 'card', 'card status', { sourceKind: 'action-cards' }),
  ]
  assert.deepEqual(runDefinition(definition, events), [])
})

test('image-only or file-only user messages still appear', () => {
  const { api } = loadClient()
  const definition = api.__test.userDefinition
  const nodes = runDefinition(definition, [userMessage(1, 'm1', null, { images: ['photo.png'] })])
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].data.text, '')
  assert.equal(nodes[0].data.imageCount, 1)
})

// ---------------------------------------------------------------------------
// ask_user_question answers
// ---------------------------------------------------------------------------

test('native ask_user_question answers pair questions with selections and custom text', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [
    askCall(20, 'call-1', [
      { id: 'q1', header: '路线', question: '走哪条路？', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: '还有补充吗？' },
    ]),
    askResult(22, 'call-1', [
      { id: 'q1', selected: ['A'] },
      { id: 'q2', selected: [], custom: '用小程序' },
    ]),
  ]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].anchorSeq, 22)
  assert.equal(nodes[0].data.kind, 'question')
  assert.equal(nodes[0].data.callId, 'call-1')
  assert.equal(nodes[0].data.time, events[1].time)
  assert.deepEqual(nodes[0].data.pairs, [
    { id: 'q1', header: '路线', question: '走哪条路？', selected: ['A'], custom: undefined },
    { id: 'q2', header: undefined, question: '还有补充吗？', selected: [], custom: '用小程序' },
  ])
})

test('skipped questions and multi-select answers are preserved', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [
    askCall(30, 'call-2', [
      { id: 'q1', question: 'Q1' },
      { id: 'q2', question: 'Q2', multi_select: true },
    ]),
    askResult(31, 'call-2', [
      { id: 'q1', selected: [] },
      { id: 'q2', selected: ['x', 'y'] },
    ]),
  ]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.deepEqual(nodes[0].data.pairs.map(pair => [pair.id, pair.selected, pair.custom]), [
    ['q1', [], undefined],
    ['q2', ['x', 'y'], undefined],
  ])
})

test('PTC ask_user_question sub-calls are paired by subCallId', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [
    makeEvent('tool/ptc-dispatch-start', 40, {
      rootCallId: 'root-1',
      parentCallId: 'root-1',
      subCallId: 'root-1:ptc:0',
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'q1', question: '选哪个？' }] },
    }),
    makeEvent('tool/ptc-dispatch', 41, {
      rootCallId: 'root-1',
      parentCallId: 'root-1',
      subCallId: 'root-1:ptc:0',
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'q1', question: '选哪个？' }] },
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: ['后一个'] }] }) }],
    }),
  ]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].anchorSeq, 41)
  assert.deepEqual(nodes[0].data.pairs[0], {
    id: 'q1', header: undefined, question: '选哪个？', selected: ['后一个'], custom: undefined,
  })
})

test('late user-question-reply messages settle a continued question', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const replyPayload = {
    kind: 'answer_to_pending_question',
    tool: 'ask_user_question',
    callId: 'call-late',
    questions: [{ id: 'q1', header: '慢', question: '晚点再答？' }],
    answers: [{ id: 'q1', selected: ['好'] }],
  }
  const events = [
    askCall(50, 'call-late', [{ id: 'q1', header: '慢', question: '晚点再答？' }]),
    askResult(51, 'call-late', [], { isError: true }),
    userMessage(60, 'reply-1', JSON.stringify(replyPayload), { sourceKind: 'user-question-reply', callId: 'call-late' }),
  ]
  // Replace the error result with a timeout text payload, not an answers payload.
  events[1] = makeEvent('tool/result', 51, {
    message: {
      role: 'tool',
      source: { kind: 'tool', callId: 'call-late' },
      toolCallId: 'call-late',
      content: [{ type: 'text', text: 'ask_user_question timed out before the user answered' }],
      isError: true,
    },
  }, { surfaceOp: 'append' })

  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].anchorSeq, 60)
  assert.equal(nodes[0].data.time, events[2].time)
  assert.deepEqual(nodes[0].data.pairs, [
    { id: 'q1', header: '慢', question: '晚点再答？', selected: ['好'], custom: undefined },
  ])
  // The reply must not also show up as a direct user message.
  assert.deepEqual(runDefinition(api.__test.userDefinition, events), [])
})

test('a result whose question call is outside the window is hidden, not guessed', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [askResult(70, 'call-orphan', [{ id: 'q1', selected: ['选项 B'] }])]
  // Without the ask_user_question call, the questions are unknown; the answer
  // alone is not shown as a bare choice.
  assert.deepEqual(runDefinition(definition, events), [])
})

test('other tool results, errors, and pending payloads are not question choices', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [
    makeEvent('tool/result', 80, {
      message: {
        role: 'tool',
        source: { kind: 'tool', callId: 'bash-1' },
        toolCallId: 'bash-1',
        content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'q1', selected: ['fake'] }] }) }],
        isError: false,
      },
    }, { surfaceOp: 'append' }),
    askResult(81, 'call-err', [{ id: 'q1', selected: ['x'] }], { isError: true }),
    makeEvent('tool/result', 82, {
      message: {
        role: 'tool',
        source: { kind: 'tool', callId: 'call-pending' },
        toolCallId: 'call-pending',
        content: [{ type: 'text', text: JSON.stringify({ pending: true }) }],
        isError: false,
      },
    }, { surfaceOp: 'append' }),
  ]
  assert.deepEqual(runDefinition(definition, events), [])
})

test('a malformed result keeps the question context from emitting', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [
    askCall(83, 'call-bad', [{ id: 'q1', question: 'Q' }]),
    askResult(84, 'call-bad', [{ id: 'other', selected: ['x'] }]),
  ]
  const nodes = runDefinition(definition, events)
  // The answer id does not match the question id but the batch still carries
  // the question text; it is shown as a pair with no matching selection.
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].data.pairs[0].id, 'q1')
  assert.deepEqual(nodes[0].data.pairs[0].selected, [])
  assert.equal(nodes[0].data.pairs.length, 2)
  assert.deepEqual(nodes[0].data.pairs[1].selected, ['x'])
})

test('a question without an answer is not shown', () => {
  const { api } = loadClient()
  const definition = api.__test.questionDefinition
  const events = [askCall(90, 'call-open', [{ id: 'q1', question: '还在等回答' }])]
  assert.deepEqual(runDefinition(definition, events), [])
})

// ---------------------------------------------------------------------------
// Approvals, commands, action cards
// ---------------------------------------------------------------------------

test('approvals show only allowed-once and rejected decisions', () => {
  const { api } = loadClient()
  const definition = api.__test.approvalDefinition
  const events = [
    makeEvent('approval/asked', 100, { id: 'a1', toolName: 'bash', reason: '要不要跑这个命令' }),
    makeEvent('approval/decided', 101, { id: 'a1', outcome: 'allowed-once' }),
    makeEvent('approval/asked', 102, { id: 'a2', toolName: 'write' }),
    makeEvent('approval/decided', 103, { id: 'a2', outcome: 'rejected' }),
    makeEvent('approval/asked', 104, { id: 'a3', toolName: 'bash' }),
    makeEvent('approval/decided', 105, { id: 'a3', outcome: 'unavailable' }),
    makeEvent('approval/asked', 106, { id: 'a4', toolName: 'bash' }),
    makeEvent('approval/decided', 107, { id: 'a4', outcome: 'cancelled' }),
    makeEvent('approval/asked', 108, { id: 'a5', toolName: 'bash' }),
  ]
  const nodes = runDefinition(definition, events).sort((left, right) => left.anchorSeq - right.anchorSeq)
  assert.equal(nodes.length, 2)
  assert.deepEqual(nodes[0].data, {
    kind: 'approval',
    seq: 101,
    time: events[1].time,
    toolName: 'bash',
    reason: '要不要跑这个命令',
    outcome: 'allowed-once',
  })
  assert.deepEqual(nodes[1].data, {
    kind: 'approval',
    seq: 103,
    time: events[3].time,
    toolName: 'write',
    reason: null,
    outcome: 'rejected',
  })
})

test('a decision whose ask is outside the window still appears without a tool name', () => {
  const { api } = loadClient()
  const definition = api.__test.approvalDefinition
  const events = [makeEvent('approval/decided', 110, { id: 'a1', outcome: 'rejected' })]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].data.toolName, null)
  assert.equal(nodes[0].data.outcome, 'rejected')
})

test('slash commands become command items', () => {
  const { api } = loadClient()
  const definition = api.__test.commandDefinition
  const events = [
    makeEvent('command/run', 120, { commandId: 'c1', name: 'compact', args: ' keep 10', source: { kind: 'user' } }),
    makeEvent('command/done', 121, { commandId: 'c1', kind: 'success', text: 'done' }),
    makeEvent('command/run', 122, { commandId: 'c2', name: 'clear', source: { kind: 'user' } }),
  ]
  const nodes = runDefinition(definition, events).sort((left, right) => left.anchorSeq - right.anchorSeq)
  assert.equal(nodes.length, 2)
  assert.equal(nodes[0].data.name, 'compact')
  assert.equal(nodes[0].data.args, ' keep 10')
  assert.equal(nodes[0].anchorSeq, 120)
  assert.equal(nodes[1].data.name, 'clear')
  assert.equal(nodes[1].data.args, undefined)
})

test('action-card decision plugin records become card items', () => {
  const { api } = loadClient()
  const definition = api.__test.cardDefinition
  const events = [
    makeEvent('plugin:action-cards/decision', 130, {
      callId: 'card-1',
      action: 'open-file',
      phase: 'done',
      data: { target: 'a.md', count: 2, nested: { ignored: true } },
    }, { ignorable: true }),
    makeEvent('plugin:action-cards/decision', 131, {
      callId: 'card-2',
      action: 'x',
      phase: 'dismissed',
    }, { ignorable: false }),
    makeEvent('plugin:action-cards/decision', 132, {
      callId: 'card-3',
      action: 'y',
      phase: '',
    }, { ignorable: true }),
  ]
  const nodes = runDefinition(definition, events)
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].anchorSeq, 130)
  assert.deepEqual(nodes[0].data, {
    kind: 'card',
    seq: 130,
    time: events[0].time,
    callId: 'card-1',
    action: 'open-file',
    phase: 'done',
    fields: { target: 'a.md', count: 2, nested: { ignored: true } },
  })
})

// ---------------------------------------------------------------------------
// Builder and ordering
// ---------------------------------------------------------------------------

test('builder sorts nodes by anchor sequence and keeps snapshot identity when unchanged', () => {
  const { api } = loadClient()
  const Builder = api.__test.MineSnapshotBuilder
  const builder = new Builder()
  const dataA = { kind: 'user', seq: 10, time: 1, text: 'a' }
  const dataB = { kind: 'command', seq: 20, time: 2, name: 'x' }
  const nodeA = { key: 'k-a', kind: 'mine-item', id: 'a', target: 'mine', anchorSeq: 10, data: dataA }
  const nodeB = { key: 'k-b', kind: 'mine-item', id: 'b', target: 'mine', anchorSeq: 20, data: dataB }
  const first = builder.replace({ nodes: [nodeB, nodeA] })
  assert.deepEqual(first.items.map(item => item.key), ['k-a', 'k-b'])
  assert.equal(builder.apply({ upserts: [{ ...nodeA, data: dataA, anchorSeq: 10 }] }), first)

  const dataC = { kind: 'user', seq: 15, time: 1.5, text: 'mid' }
  const nodeC = { key: 'k-c', kind: 'mine-item', id: 'c', target: 'mine', anchorSeq: 15, data: dataC }
  const second = builder.apply({ upserts: [nodeC] })
  assert.notEqual(second, first)
  assert.deepEqual(second.items.map(item => item.key), ['k-a', 'k-c', 'k-b'])

  const dataB2 = { kind: 'command', seq: 20, time: 2, name: 'x', args: 'now' }
  const third = builder.apply({ upserts: [{ ...nodeB, data: dataB2 }] })
  assert.notEqual(third, second)
  assert.deepEqual(third.items.find(item => item.key === 'k-b').args, 'now')
})

test('items from all definitions merge into one chronological list', () => {
  const { api } = loadClient()
  const defs = api.__test
  const events = [
    userMessage(1, 'u1', '第一句'),
    askCall(2, 'q1', [{ id: 'x', question: '问题' }]),
    askResult(3, 'q1', [{ id: 'x', selected: ['是'] }]),
    makeEvent('command/run', 4, { commandId: 'c1', name: 'compact', source: { kind: 'user' } }),
    makeEvent('approval/asked', 5, { id: 'a1', toolName: 'bash' }),
    makeEvent('approval/decided', 6, { id: 'a1', outcome: 'allowed-once' }),
    makeEvent('plugin:action-cards/decision', 7, { callId: 'card1', action: 'open', phase: 'dismissed' }, { ignorable: true }),
  ]
  const nodes = [
    ...runDefinition(defs.userDefinition, events),
    ...runDefinition(defs.questionDefinition, events),
    ...runDefinition(defs.approvalDefinition, events),
    ...runDefinition(defs.commandDefinition, events),
    ...runDefinition(defs.cardDefinition, events),
  ]
  const builder = new defs.MineSnapshotBuilder()
  const snapshot = builder.replace({ nodes })
  assert.deepEqual(snapshot.items.map(item => item.kind), ['user', 'question', 'command', 'approval', 'card'])
  assert.deepEqual(snapshot.items.map(item => item.seq), [1, 3, 4, 6, 7])
})

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('time formatting is local, compact within the year, and guarded', () => {
  const { api } = loadClient()
  const formatTime = api.__test.formatTime
  const date = new Date(2026, 11, 21, 9, 51, 0)
  const sameYear = new Date(2026, 5, 1, 12, 0, 0).getTime()
  assert.equal(formatTime(date.getTime(), sameYear), '12-21 09:51')
  const otherYear = new Date(2027, 0, 1, 0, 0, 0).getTime()
  assert.equal(formatTime(date.getTime(), otherYear), '2026-12-21 09:51')
  assert.equal(formatTime(Number.NaN), '')
  assert.equal(formatTime('nope'), '')
})

test('parsers tolerate malformed or partial payloads', () => {
  const { api } = loadClient()
  const t = api.__test
  assert.deepEqual(t.parseQuestions('not json'), [])
  assert.deepEqual(t.parseQuestions({ questions: [{ id: 'a', question: 'Q' }, { id: 'a', question: 'dup' }, { question: 'no id' }] }), [
    { id: 'a', question: 'Q', header: undefined },
  ])
  assert.equal(t.parseAnswersValue(null), null)
  assert.equal(t.parseAnswersValue({ answers: [] }), null)
  assert.deepEqual(t.parseAnswersValue({
    answers: [
      { id: 'a', selected: ['x'], custom: '' },
      { id: 'b', selected: [], custom: 'c' },
      { id: 'bad', selected: 'x' },
    ],
  }), [
    { id: 'a', selected: ['x'] },
    { id: 'b', selected: [], custom: 'c' },
  ])
  assert.deepEqual(t.extractUserContent([
    { type: 'text', text: 'hi' },
    { type: 'image', attachment: {} },
    { type: 'file' },
  ]), { text: 'hi', imageCount: 1, imageNames: [], files: ['file'] })
  assert.equal(t.describeFields({ nested: { skip: true }, ok: 'yes', n: 2, b: false, list: ['a', 1], empty: [] }), 'ok: yes · n: 2 · b: false · list: a, 1')
  assert.equal(t.describeFields({ long: 'x'.repeat(100) }), `long: ${'x'.repeat(79)}…`)
  assert.equal(t.localizedPhase('enabled', key => key), 'card.phase.enabled')
  assert.equal(t.localizedPhase('mystery', key => key), 'card.phase.recorded')
})

// ---------------------------------------------------------------------------
// View rendering
// ---------------------------------------------------------------------------

/** Expand fake React elements down to text so rendered copy can be asserted. */
function expandElements(react, node, props = {}) {
  if (node === null || node === undefined || typeof node === 'boolean') return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(child => expandElements(react, child, props))
  if (typeof node.type === 'function') {
    react.reset()
    const rendered = node.type({ ...props, ...node.props, children: node.children })
    return expandElements(react, rendered, props)
  }
  return (node.children ?? []).flatMap(child => expandElements(react, child, props))
}

function findAll(react, node, predicate, props = {}) {
  if (node === null || node === undefined || typeof node === 'boolean') return []
  if (typeof node === 'string' || typeof node === 'number') return []
  if (Array.isArray(node)) return node.flatMap(child => findAll(react, child, predicate, props))
  if (typeof node.type === 'function') {
    react.reset()
    const rendered = node.type({ ...props, ...node.props, children: node.children })
    return findAll(react, rendered, predicate, props)
  }
  const found = predicate(node) ? [node] : []
  return found.concat((node.children ?? []).flatMap(child => findAll(react, child, predicate, props)))
}

test('auto-load decision stops at the default count or when history is unavailable', () => {
  const { api } = loadClient()
  const decide = api.__test.shouldAutoLoadOlder
  const base = {
    itemCount: 0, hasMore: true, openState: 'open', olderBusy: false,
    historyLoadStatus: 'idle', snapshotReady: true,
  }
  assert.equal(api.__test.AUTO_LOAD_ITEMS, 20)
  assert.equal(decide(base), true)
  assert.equal(decide({ ...base, itemCount: 19 }), true)
  assert.equal(decide({ ...base, itemCount: 20 }), false)
  assert.equal(decide({ ...base, hasMore: false }), false)
  assert.equal(decide({ ...base, openState: 'cold' }), false)
  assert.equal(decide({ ...base, openState: 'loading' }), false)
  assert.equal(decide({ ...base, openState: 'error' }), false)
  assert.equal(decide({ ...base, olderBusy: true }), false)
  assert.equal(decide({ ...base, historyLoadStatus: 'error' }), false)
  assert.equal(decide({ ...base, snapshotReady: false }), false)
})

test('MineView auto-loads older pages until at least 20 items are loaded', async () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const makeItems = (prefix, count) => Array.from({ length: count }, (_, index) => ({
    key: `${prefix}-${index}`, kind: 'user', seq: index, time: 1_800_000_000_000 + index,
    text: 'hi', imageCount: 0, imageNames: [], files: [],
  }))
  let items = makeItems('a', 2)
  let pages = 0
  const props = {
    t,
    sessionId: 'session-1',
    useMineTab: selector => selector({ items }),
    useSession: selector => selector({
      hasMore: true, openState: 'open', loadingOlder: false, historyLoadStatus: 'idle',
    }),
    useProjection: () => undefined,
    loadOlder: () => {
      pages += 1
      items = [...makeItems(`p${pages}`, 10), ...items]
      return Promise.resolve(true)
    },
  }
  const flushEffects = async () => {
    for (const effect of react.effects.splice(0)) effect()
    await new Promise(resolve => setImmediate(resolve))
  }

  react.beginRender()
  api.__test.MineView(props)
  await flushEffects()
  assert.equal(pages, 1, 'first page loaded automatically')
  react.beginRender()
  api.__test.MineView(props)
  await flushEffects()
  assert.equal(pages, 2, 'second page reached 22 items')
  react.beginRender()
  api.__test.MineView(props)
  await flushEffects()
  assert.equal(pages, 2, 'no further loading once 20 items are loaded')
})

test('MineView does not repeat an auto-load that made no progress', async () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const item = {
    key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000,
    text: 'hi', imageCount: 0, imageNames: [], files: [],
  }
  let pages = 0
  const props = {
    t,
    sessionId: 'session-1',
    useMineTab: selector => selector({ items: [item] }),
    useSession: selector => selector({
      hasMore: true, openState: 'open', loadingOlder: false, historyLoadStatus: 'idle',
    }),
    useProjection: () => undefined,
    loadOlder: () => { pages += 1; return Promise.resolve(false) },
  }
  const flushEffects = async () => {
    for (const effect of react.effects.splice(0)) effect()
    await new Promise(resolve => setImmediate(resolve))
  }

  react.beginRender()
  api.__test.MineView(props)
  await flushEffects()
  assert.equal(pages, 1)
  react.beginRender()
  api.__test.MineView(props)
  await flushEffects()
  assert.equal(pages, 1, 'same stalled state is not retried')
})

test('MineView waits for the mine snapshot before auto-loading', async () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  let pages = 0
  const props = {
    t,
    sessionId: 'session-1',
    useMineTab: selector => selector(undefined),
    useSession: selector => selector({
      hasMore: true, openState: 'open', loadingOlder: false, historyLoadStatus: 'idle',
    }),
    useProjection: () => undefined,
    loadOlder: () => { pages += 1; return Promise.resolve(true) },
  }
  react.beginRender()
  const tree = api.__test.MineView(props)
  for (const effect of react.effects.splice(0)) effect()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pages, 0)
  assert.match(expandElements(react, tree).join(''), /载入历史…/)
})

test('MineView renders empty state, summary, and load-earlier control', async () => {
  const { api, react } = loadClient()
  const calls = { loadOlder: 0, projectionKey: undefined }
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const props = {
    t,
    useMineTab: selector => selector({ items: [] }),
    useSession: selector => selector({ hasMore: false }),
    useProjection: (key) => { calls.projectionKey = key; return undefined },
    loadOlder: () => { calls.loadOlder += 1; return Promise.resolve(false) },
  }
  const emptyTree = api.__test.MineView(props)
  const emptyText = expandElements(react, emptyTree).join('')
  assert.match(emptyText, /暂无你的输入与选择/)
  assert.match(emptyText, /这里只显示你在本会话发送的消息/)
  assert.equal(calls.projectionKey, 'actionCards')

  const withMore = { ...props, useSession: selector => selector({ hasMore: true }) }
  const tree = api.__test.MineView(withMore)
  const buttons = findAll(react, tree, node => node.type === 'button')
  assert.equal(buttons.length, 1)
  assert.equal(expandElements(react, tree).includes('加载更早的记录'), true)
  buttons[0].props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(calls.loadOlder, 1)
})

test('MineView renders each item kind and card proposal titles', () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const items = [
    { key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000, text: '你好', imageCount: 1, imageNames: ['a.png'], files: ['b.md'] },
    {
      key: 'q', kind: 'question', seq: 2, time: 1_800_000_001_000, callId: 'call',
      pairs: [
        { id: '1', header: '头', question: '问题一', selected: ['选项'], custom: undefined },
        { id: '2', question: '问题二', selected: [], custom: '自己写的' },
        { id: '3', question: '问题三', selected: [], custom: undefined },
      ],
    },
    { key: 'a', kind: 'approval', seq: 3, time: 1_800_000_002_000, toolName: 'bash', reason: '原因', outcome: 'allowed-once' },
    { key: 'c', kind: 'command', seq: 4, time: 1_800_000_003_000, name: 'compact', args: 'keep 5' },
    { key: 'k', kind: 'card', seq: 5, time: 1_800_000_004_000, callId: 'card-1', action: 'open', phase: 'dismissed', fields: { target: 'a.md' } },
  ]
  const cards = {
    proposals: { 'card-1': { title: '打开文件' } },
    decisions: { 'card-1': { phase: 'dismissed' } },
  }
  const props = {
    t,
    useMineTab: selector => selector({ items }),
    useSession: selector => selector({ hasMore: false }),
    useProjection: () => cards,
    loadOlder: () => Promise.resolve(false),
  }
  const tree = api.__test.MineView(props)
  const text = expandElements(react, tree).join('')
  assert.match(text, /已载入 5 条 · 只显示我的输入与选择/)
  assert.match(text, /你好/)
  assert.match(text, /图片 ×1/)
  assert.match(text, /文件：b\.md/)
  assert.match(text, /问题一/)
  assert.match(text, /选项/)
  assert.match(text, /其他：自己写的/)
  assert.match(text, /已跳过/)
  assert.match(text, /已允许：bash/)
  assert.match(text, /原因：原因/)
  assert.match(text, /\/compact keep 5/)
  assert.match(text, /打开文件 · 已关闭/)
  assert.match(text, /字段：target: a\.md/)

  const rejected = api.__test.MineView({
    ...props,
    useMineTab: selector => selector({ items: [{ ...items[2], outcome: 'rejected', toolName: null }] }),
  })
  assert.match(expandElements(react, rejected).join(''), /已拒绝/)
})

test('MineView shows history loading and open-error states instead of the empty state', () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const base = {
    t,
    useMineTab: selector => selector({ items: [] }),
    useProjection: () => undefined,
    loadOlder: () => Promise.resolve(false),
  }
  const loading = api.__test.MineView({
    ...base,
    useSession: selector => selector({
      hasMore: false, openState: 'loading', openError: null, loadingOlder: false, historyLoadStatus: 'idle',
    }),
  })
  assert.match(expandElements(react, loading).join(''), /载入历史…/)
  assert.doesNotMatch(expandElements(react, loading).join(''), /暂无你的输入与选择/)

  const failed = api.__test.MineView({
    ...base,
    useSession: selector => selector({
      hasMore: false, openState: 'error', openError: { message: 'boom', code: 'E_NET' },
      loadingOlder: false, historyLoadStatus: 'idle',
    }),
  })
  const failedText = expandElements(react, failed).join('')
  assert.match(failedText, /历史加载失败：boom（E_NET）/)
  assert.doesNotMatch(failedText, /暂无你的输入与选择/)
})

test('older-history button follows host loading and error states', () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const base = {
    t,
    useMineTab: selector => selector({ items: [{ key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000, text: 'hi', imageCount: 0, imageNames: [], files: [] }] }),
    useProjection: () => undefined,
    loadOlder: () => Promise.resolve(false),
  }
  const loadingTree = api.__test.MineView({
    ...base,
    useSession: selector => selector({
      hasMore: true, openState: 'open', openError: null, loadingOlder: true, historyLoadStatus: 'loading',
    }),
  })
  const loadingButtons = findAll(react, loadingTree, node => node.type === 'button')
  assert.equal(loadingButtons.length, 1)
  assert.equal(loadingButtons[0].props.disabled, true)
  assert.deepEqual(loadingButtons[0].children, ['正在加载'])

  const errorTree = api.__test.MineView({
    ...base,
    useSession: selector => selector({
      hasMore: true, openState: 'open', openError: null, loadingOlder: false, historyLoadStatus: 'error',
    }),
  })
  const errorButtons = findAll(react, errorTree, node => node.type === 'button')
  assert.equal(errorButtons.length, 1)
  assert.equal(errorButtons[0].props.disabled, false)
  assert.deepEqual(errorButtons[0].children, ['重新加载'])
})

test('MineView exposes a focusable region and labelled collapse controls', () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const tree = api.__test.MineView({
    t,
    useMineTab: selector => selector({ items: [] }),
    useSession: selector => selector({
      hasMore: false, openState: 'open', openError: null, loadingOlder: false, historyLoadStatus: 'idle',
    }),
    useProjection: () => undefined,
    loadOlder: () => Promise.resolve(false),
  })
  assert.equal(tree.props.role, 'region')
  assert.equal(tree.props.tabIndex, 0)
  assert.equal(tree.props['aria-label'], '我的')

  const longText = 'x'.repeat(200)
  const itemTree = api.__test.MineItem({
    item: { key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000, text: longText, imageCount: 0, imageNames: [], files: [] },
    t,
    cards: undefined,
  })
  const toggle = findAll(react, itemTree, node => node.type === 'button')[0]
  assert.match(toggle.props['aria-controls'], /^dsh-mine-test-/)
  const textNode = findAll(react, itemTree, node => node.type === 'div' && /is-clamped/.test(node.props.className ?? ''))[0]
  assert.ok(textNode)
  assert.match(textNode.props.id, /^dsh-mine-test-/)
})

test('long user text collapses with an expand toggle', () => {
  const { api, react } = loadClient()
  const t = (key, vars = {}) => translate(api.__test.ZH[key] ?? key, vars)
  const longText = 'a\n'.repeat(20)
  const tree = api.__test.MineItem({
    item: { key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000, text: longText, imageCount: 0, imageNames: [], files: [] },
    t,
    cards: undefined,
  })
  const toggles = findAll(react, tree, node => node.type === 'button')
  assert.equal(toggles.length, 1)
  assert.equal(toggles[0].children[0], '展开全部')
  const text = expandElements(react, tree).join('')
  assert.match(text, /a\n/)
  const shortTree = api.__test.MineItem({
    item: { key: 'u', kind: 'user', seq: 1, time: 1_800_000_000_000, text: 'short', imageCount: 0, imageNames: [], files: [] },
    t,
    cards: undefined,
  })
  assert.equal(findAll(react, shortTree, node => node.type === 'button').length, 0)
})

test('style uses host theme tokens and the module id matches the package name', () => {
  const { api, definition } = loadClient()
  assert.equal(definition.id, 'dsh-mine-tab')
  assert.ok(api.inject.includes('slots'))
  assert.ok(api.inject.includes('uiConversation'))
  assert.ok(api.inject.includes('uiSession'))
  const css = api.__test.CSS
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/)
  assert.doesNotMatch(css, /\brgba?\(/)
  assert.match(css, /--dsw-alias-label-primary/)
  assert.ok([...css.matchAll(/var\((--[a-z0-9-]+)/g)].every(match => match[1].startsWith('--dsw-') || match[1].startsWith('--dsh-') || match[1].startsWith('--ds-')))
})
