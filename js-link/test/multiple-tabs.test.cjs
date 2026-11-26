const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const path = require('node:path')
const { buildSync } = require('esbuild')

// Independent browser globals and sessionStorage, shared origin-localStorage.
const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../src/index.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  write: false
}).outputFiles[0].text

function storage(map) {
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size }
  }
}

function tab(shared = new Map(), session = new Map(), href = 'https://merchant.example/', options = {}) {
  const elements = new Map()
  const timers = new Map()
  const redirects = []
  const messages = []
  const popups = []
  const events = []
  const historyChanges = []
  let nextTimer = 0
  let closeCalls = 0
  let failPost = false
  let failIframe = false
  let blockedPopups = 0
  function element(tag) {
    return {
      attrs: {},
      children: [],
      listeners: new Map(),
      contentWindow: tag === 'iframe' ? {} : null,
      setAttribute(key, value) {
        this.attrs[key] = value
        if (key === 'id') elements.set(value, this)
      },
      appendChild(child) { this.children.push(child) },
      addEventListener(type, listener) { this.listeners.set(type, listener) },
      click() { this.listeners.get('click')?.() },
      focus() {},
      remove() { elements.delete(this.attrs.id) }
    }
  }
  const location = Object.assign(new URL(href), {
    assign: url => redirects.push(url),
    replace: url => redirects.push(url)
  })
  const window = {
    location,
    history: {
      state: { merchantState: 'preserved' },
      replaceState(state, title, url) {
        this.state = state
        location.href = new URL(url, location.href).href
        historyChanges.push(location.href)
      }
    },
    setInterval(fn) { const id = ++nextTimer; timers.set(id, fn); return id },
    clearInterval(id) { timers.delete(id) },
    dispatchEvent(event) { events.push(event) },
    close() { closeCalls++ },
    open(initialUrl) {
      if (blockedPopups > 0) { blockedPopups--; return null }
      const popupSession = new Map(session)
      const popupRedirects = []
      const popup = {
        initialUrl, session: popupSession, redirects: popupRedirects,
        sessionStorage: storage(popupSession),
        location: { replace: url => popupRedirects.push(url) },
        closed: false, close() { this.closed = true }
      }
      popups.push(popup)
      return popup
    },
    parent: { postMessage(data) {
      if (failPost) { failPost = false; throw new Error('postMessage failed') }
      messages.push({ data, origin: location.origin, source: window })
    } }
  }
  const document = {
    body: { appendChild() {} }, head: { appendChild() {} },
    createElement(tag) {
      if (tag === 'iframe' && failIframe) { failIframe = false; throw new Error('iframe creation failed') }
      return element(tag)
    },
    getElementById: id => elements.get(id)
  }
  const context = { module: { exports: {} }, require, window, document,
    localStorage: storage(shared), sessionStorage: storage(session),
    URL, URLSearchParams, CustomEvent: class {
      constructor(type, options) { this.type = type; this.detail = options.detail }
    } }
  vm.runInNewContext(bundle, context)
  const api = context.module.exports
  api.createLinkModal(options)
  function flushMessages() {
    while (messages.length) window.onmessage?.(messages.shift())
  }
  return {
    api, shared, session, redirects, popups, events, historyChanges, flushMessages,
    currentUrl: () => new URL(location.href),
    historyState: () => window.history.state,
    flushNextMessage() {
      if (messages.length) window.onmessage?.(messages.shift())
    },
    iframeWindow() { flushMessages(); return elements.get('link-iframe')?.contentWindow },
    receive(source, data, origin = 'https://link.blockmate.io') {
      window.onmessage({ source, data, origin })
    },
    redirect(targetUrl, inNewTab = true) {
      flushMessages()
      window.onmessage({ source: elements.get('link-iframe')?.contentWindow,
        data: { type: 'redirect', targetUrl, inNewTab }, origin: 'https://link.blockmate.io' })
    },
    failNextPostMessage() { failPost = true },
    failNextIframeCreation() { failIframe = true },
    blockNextPopups(count = 1) { blockedPopups = count },
    hasRedirectRecovery: () => elements.has('blockmate-redirect-recovery'),
    redirectRecoveryText: () => elements.get('blockmate-redirect-recovery')?.children[0].textContent,
    retryRedirect() { elements.get('blockmate-redirect-recovery')?.children[1].click() },
    dismissRedirect() { elements.get('blockmate-redirect-recovery')?.children[2].click() },
    poll() { flushMessages(); for (const fn of [...timers.values()]) fn() },
    hasIframe: () => elements.has('link-iframe'),
    hasSpinner: () => elements.has('iframe-loading-spinner'),
    src() { flushMessages(); return new URL(elements.get('link-iframe').attrs.src) },
    close() { flushMessages(); window.onmessage({ source: elements.get('link-iframe')?.contentWindow,
      data: { type: 'close' }, origin: 'https://link.blockmate.io' }) },
    get closeCalls() { return closeCalls }
  }
}

const operations = [
  ['deposit', 'deposit', 'depositId', 'deposit_id', '/deposit-exchange'],
  ['directDeposit', 'deposit', 'depositId', 'deposit_id', '/deposit-wallet-connect'],
  ['withdrawal', 'withdrawal', 'withdrawalId', 'withdrawal_id', '/withdrawal-exchange'],
  ['directWithdrawal', 'withdrawal', 'withdrawalId', 'withdrawal_id', '/withdrawal-wallet-connect']
]

for (const [type, kind, idProp, callbackProp, route] of operations) {
  test(`${type}: a refreshed default JWT replaces the cached default on resume and reload`, () => {
    const shared = new Map()
    const a = tab(shared, new Map(), undefined, { jwt: 'old-default' })
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A' })
    assert.deepEqual(a.src().searchParams.getAll('jwt'), ['old-default'])
    a.close()
    a.api.createLinkModal({ jwt: 'refreshed-default' })
    assert.equal(a.session.get(`blockmate:${kind}:A:jwt`), 'refreshed-default')
    tab(shared, new Map(), `https://merchant.example/?${callbackProp}=A&success=true`).poll()
    a.poll()
    assert.equal(a.src().pathname, route)
    assert.deepEqual(a.src().searchParams.getAll('jwt'), ['refreshed-default'])
    a.close()
    // Persist the refresh even if the next initialization supplies no JWT.
    const reloaded = tab(shared, a.session)
    tab(shared, new Map(), `https://merchant.example/?${callbackProp}=A&oauthConnectedAccount=A`).poll()
    reloaded.poll()
    assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['refreshed-default'])
    assert.equal([...shared.values()].includes('refreshed-default'), false)
  })

  test(`${type}: an operation JWT keeps precedence over refreshed defaults until explicitly reopened without an override`, () => {
    const shared = new Map()
    const a = tab(shared, new Map(), undefined, { jwt: 'old-default' })
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'operation-jwt' })
    a.close()
    a.api.createLinkModal({ jwt: 'refreshed-default' })
    tab(shared, new Map(), `https://merchant.example/?${callbackProp}=A&success=true`).poll()
    a.poll()
    assert.deepEqual(a.src().searchParams.getAll('jwt'), ['operation-jwt'])
    a.close()
    const reloaded = tab(shared, a.session, undefined, { jwt: 'latest-default' })
    tab(shared, new Map(), `https://merchant.example/?${callbackProp}=A&oauthConnectedAccount=A`).poll()
    reloaded.poll()
    assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['operation-jwt'])
    reloaded.close()
    // An explicit new opening without an override uses the current default.
    reloaded.api.handleOpen(type, undefined, undefined, { [idProp]: 'A' })
    assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['latest-default'])
    reloaded.close()
    reloaded.api.handleOpen(type, undefined, undefined, { [idProp]: 'B' })
    assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['latest-default'])
  })

  test(`${type}: a blocked popup retains the modal and defers close until a successful user retry`, () => {
    let redirectCleanups = 0
    const a = tab(new Map(), new Map(), undefined, {
      cleanupActions: { redirect() { redirectCleanups++ } }
    })
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A', lang: 'sk' })
    const source = a.iframeWindow()
    a.blockNextPopups(2)
    a.redirect('https://provider.example/authorize?state=original')
    a.receive(source, { type: 'close', endResult: 'redirect', operationId: 'A' })
    assert.equal(a.hasIframe(), true)
    assert.equal(a.hasRedirectRecovery(), true)
    assert.match(a.redirectRecoveryText(), /Prehliadač/)
    assert.equal(a.popups.length, 0)
    assert.equal(a.events.length, 0)
    assert.equal(redirectCleanups, 0)
    a.retryRedirect()
    assert.equal(a.hasRedirectRecovery(), true)
    assert.equal(a.hasIframe(), true)
    assert.equal(a.events.length, 0)
    a.retryRedirect()
    assert.equal(a.popups.length, 1)
    assert.deepEqual(a.popups[0].redirects, ['https://provider.example/authorize?state=original'])
    assert.equal(a.popups[0].session.get('bm_link_callback_tab'), 'true')
    assert.equal(a.session.get('blockmate:' + kind + ':A:jwt'), 'jwt-A')
    assert.equal(a.hasRedirectRecovery(), false)
    assert.equal(a.hasIframe(), false)
    assert.equal(a.hasSpinner(), false)
    assert.equal(a.events.length, 1)
    assert.equal(a.events[0].detail.endResult, 'redirect')
    assert.equal(a.events[0].detail.operation_id, 'A')
    assert.equal(redirectCleanups, 1)
    a.retryRedirect()
    assert.equal(a.popups.length, 1)
    assert.equal(a.events.length, 1)
  })

  test(`${type}: an ID-less automatic close is deferred while a popup is blocked`, () => {
    const a = tab()
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    a.blockNextPopups()
    a.redirect('https://provider.example/authorize')
    a.close()
    assert.equal(a.hasIframe(), true)
    assert.match(a.redirectRecoveryText(), /Your browser/)
    assert.equal(a.events.length, 0)
    a.retryRedirect()
    assert.equal(a.popups.length, 1)
    assert.equal(a.hasIframe(), false)
    assert.equal(a.events.length, 1)
  })

  test(`${type}: the user can dismiss a blocked redirect and start another operation`, () => {
    const a = tab()
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    a.blockNextPopups()
    a.redirect('https://provider.example/authorize')
    a.dismissRedirect()
    assert.equal(a.hasIframe(), false)
    assert.equal(a.hasRedirectRecovery(), false)
    assert.equal(a.hasSpinner(), false)
    assert.equal(a.events.length, 1)
    assert.equal(a.events[0].detail.endResult, 'redirect')
    assert.equal(a.events[0].detail.operation_id, 'A')
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'B', jwt: 'jwt-B' })
    assert.equal(a.src().searchParams.get(idProp), 'B')
    a.close()
    assert.equal(a.events.length, 2)
  })

  test(`${type}: same-tab OAuth resumes without closing the tab or reloading the page`, () => {
    const shared = new Map()
    const owner = tab(shared)
    owner.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A', lang: 'sk' })
    owner.redirect('https://provider.example/authorize', false)
    const callback = tab(shared, owner.session,
      `https://merchant.example/?${callbackProp}=A&oauthConnectedAccount=A&providerName=coinbase&merchant=A%26B#/checkout`)
    const historyState = callback.historyState()
    callback.poll()
    assert.equal(callback.closeCalls, 0)
    assert.equal(callback.redirects.length, 0)
    assert.equal(callback.historyChanges.length, 1)
    assert.equal(callback.historyState(), historyState)
    assert.equal(callback.currentUrl().searchParams.has('oauthConnectedAccount'), false)
    assert.equal(callback.currentUrl().searchParams.get(callbackProp), 'A')
    assert.equal(callback.currentUrl().searchParams.get('merchant'), 'A&B')
    assert.equal(callback.currentUrl().hash, '#/checkout')
    assert.equal(callback.src().pathname, route)
    assert.equal(callback.src().searchParams.get('oauthConnectedAccount'), 'A')
    assert.equal(callback.src().searchParams.get(idProp), 'A')
    assert.equal(callback.src().searchParams.get('providerName'), 'coinbase')
    assert.equal(callback.src().searchParams.get('lang'), 'sk')
    assert.deepEqual(callback.src().searchParams.getAll('jwt'), ['jwt-A'])
    assert.equal(shared.has(`blockmate:${kind}:A:oauth_connected_account`), false)
    callback.close(); callback.poll()
    assert.equal(callback.hasIframe(), false)
    assert.equal(callback.historyChanges.length, 1)
    const reloaded = tab(shared, owner.session, callback.currentUrl().href)
    reloaded.poll()
    assert.equal(reloaded.hasIframe(), false)
    assert.equal(reloaded.closeCalls, 0)
  })

  test(`${type}: marked OAuth popup only publishes and closes even with a copied owner session`, () => {
    const shared = new Map()
    const owner = tab(shared)
    owner.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    owner.redirect('https://provider.example/authorize', true)
    owner.close()
    const callback = tab(shared, owner.popups[0].session,
      `https://merchant.example/?${callbackProp}=A&oauthConnectedAccount=A`)
    callback.poll()
    assert.equal(callback.closeCalls, 1)
    assert.equal(callback.historyChanges.length, 0)
    assert.equal(callback.hasIframe(), false)
    assert.equal(shared.get(`blockmate:${kind}:A:oauth_connected_account`), 'A')
    owner.poll()
    assert.equal(owner.src().pathname, route)
    assert.equal(owner.src().searchParams.get('oauthConnectedAccount'), 'A')
    callback.poll()
    assert.equal(callback.closeCalls, 1)
    assert.equal(shared.has(`blockmate:${kind}:A:oauth_connected_account`), false)
  })

  test(`${type}: a canceled opening cannot affect the next initialization`, () => {
    for (const [nextType, nextKind, nextIdProp, nextCallbackProp, nextRoute] of operations) {
      const a = tab()
      a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
      a.api.destroyLinkModal()
      a.api.createLinkModal({})
      a.api.handleOpen(nextType, undefined, undefined, { [nextIdProp]: 'B', jwt: 'jwt-B' })
      const before = [...a.session.entries()]
      // Deliver only canceled A while B still waits in the queue.
      a.flushNextMessage()
      assert.equal(a.hasIframe(), false)
      assert.equal(a.hasSpinner(), false)
      assert.deepEqual([...a.session.entries()], before)
      // Rejecting A must not release B's reservation.
      a.api.handleOpen(type, undefined, undefined, { [idProp]: 'C', jwt: 'jwt-C' })
      assert.deepEqual([...a.session.entries()], before)
      a.flushMessages()
      assert.equal(a.src().pathname, nextRoute)
      assert.equal(a.src().searchParams.get(nextIdProp), 'B')
      assert.equal(a.src().searchParams.get(nextCallbackProp), 'B')
      assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-B'])
      const parent = new URL(Buffer.from(a.src().searchParams.get('parentUrlEncoded'), 'base64').toString())
      assert.equal(parent.searchParams.get(nextCallbackProp), 'B')
      assert.equal(a.events.length, 0)
      a.close()
      assert.equal(a.session.get(`blockmate:${nextKind}:B:jwt`), 'jwt-B')
      assert.equal(a.session.get(`blockmate:${kind}:A:jwt`), 'jwt-A')
    }
  })

  test(`${type}: closing before iframe load removes the spinner and allows reopening`, () => {
    const a = tab()
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    a.flushMessages()
    assert.equal(a.hasIframe(), true)
    assert.equal(a.hasSpinner(), true)
    // No iframe load event has fired before closing.
    a.close()
    assert.equal(a.hasIframe(), false)
    assert.equal(a.hasSpinner(), false)
    assert.equal(a.events.length, 1)
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'B', jwt: 'jwt-B' })
    a.flushMessages()
    assert.equal(a.hasSpinner(), true)
    assert.equal(a.src().searchParams.get(idProp), 'B')
    a.close()
    assert.equal(a.hasSpinner(), false)
    assert.equal(a.events.length, 2)
  })

  test(`${type}: stale iframe messages cannot affect a newly opened operation`, () => {
    for (const [nextType, , nextIdProp] of operations) {
      let successCalls = 0
      const a = tab(new Map(), new Map(), undefined, {
        cleanupActions: { success() { successCalls++ } }
      })
      a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
      const oldWindow = a.iframeWindow()
      a.close()
      a.api.handleOpen(nextType, undefined, undefined, { [nextIdProp]: 'B', jwt: 'jwt-B' })
      const currentWindow = a.iframeWindow()
      const beforeSession = [...a.session.entries()]
      const beforeEvents = a.events.length
      a.redirect('https://provider.example/current')
      const popup = a.popups[0]
      // Stale messages may lack an operation ID; source identity must suffice.
      a.receive(oldWindow, { type: 'redirectClose' })
      assert.equal(popup.closed, false)
      a.receive(oldWindow, { type: 'redirect', targetUrl: 'https://provider.example/stale' })
      assert.equal(a.redirects.length, 0)
      a.receive(oldWindow, { type: 'close', operationId: 'A', endResult: 'success', url: 'https://merchant.example/stale' })
      a.receive(oldWindow, { type: 'close', operationId: 'B', endResult: 'success' })
      assert.equal(a.hasIframe(), true)
      assert.equal(a.src().searchParams.get(nextIdProp), 'B')
      assert.deepEqual([...a.session.entries()], beforeSession)
      assert.equal(a.events.length, beforeEvents)
      assert.equal(successCalls, 0)
      // Even the current source must not act on a different operation ID.
      a.receive(currentWindow, { type: 'close', operationId: 'A', endResult: 'success' })
      a.receive(currentWindow, { type: 'redirectClose', operationId: 'A' })
      a.receive(currentWindow, { type: 'redirect', operationId: 'A', targetUrl: 'https://provider.example/wrong' })
      assert.equal(a.hasIframe(), true)
      assert.equal(popup.closed, false)
      assert.equal(a.redirects.length, 0)
      assert.equal(a.events.length, beforeEvents)
      a.receive(currentWindow, { type: 'redirectClose' })
      assert.equal(popup.closed, true)
      a.receive(currentWindow, { type: 'close', operationId: 'B', endResult: 'success' })
      assert.equal(a.hasIframe(), false)
      assert.equal(successCalls, 1)
      assert.equal(a.events.length, beforeEvents + 1)
      assert.equal(a.events.at(-1).detail.operation_id, 'B')
      // A duplicate from the removed iframe must not emit another success.
      a.receive(currentWindow, { type: 'close', operationId: 'B', endResult: 'success' })
      assert.equal(successCalls, 1)
      assert.equal(a.events.length, beforeEvents + 1)
    }
  })

  test(`${type}: callback popup cannot consume the owner's payment result after reload`, () => {
    for (const success of ['true', 'false']) {
      const shared = new Map()
      const owner = tab(shared)
      owner.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
      owner.redirect('https://provider.example/checkout')
      const popup = owner.popups[0]
      assert.equal(popup.initialUrl, 'about:blank')
      assert.deepEqual(popup.redirects, ['https://provider.example/checkout'])
      assert.equal(popup.session.get('bm_link_callback_tab'), 'true')
      assert.equal(owner.session.has('bm_link_callback_tab'), false)
      owner.close()
      const callbackUrl = `https://merchant.example/?${callbackProp}=A&success=${success}&detail=declined#/checkout`
      const callback = tab(shared, popup.session, callbackUrl)
      callback.poll()
      const resultKey = `blockmate:${kind}:A:deposit_error`
      const expectedResult = success === 'true' ? 'success' : 'declined'
      assert.equal(shared.get(resultKey), expectedResult)
      // Model navigation and another reload with no window.opener available.
      const normalizedUrl = callback.redirects[0]
      assert.equal(new URL(normalizedUrl).searchParams.get('payment_success'), success)
      for (let i = 0; i < 2; i++) {
        const returnedPopup = tab(shared, popup.session, normalizedUrl)
        returnedPopup.poll()
        assert.equal(returnedPopup.hasIframe(), false)
        assert.equal(shared.get(resultKey), expectedResult)
      }
      owner.poll()
      assert.equal(owner.src().pathname, route)
      assert.equal(owner.src().searchParams.get('depositError'), expectedResult)
      assert.deepEqual(owner.src().searchParams.getAll('jwt'), ['jwt-A'])
      assert.equal(shared.has(resultKey), false)
    }
  })

  test(`${type}: same-tab payment return still resumes after normalization`, () => {
    const shared = new Map()
    const owner = tab(shared)
    owner.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    owner.redirect('https://provider.example/checkout', false)
    assert.equal(owner.popups.length, 0)
    assert.equal(owner.session.has('bm_link_callback_tab'), false)
    const callback = tab(shared, owner.session,
      `https://merchant.example/?${callbackProp}=A&success=true`)
    callback.poll()
    const returned = tab(shared, owner.session, callback.redirects[0])
    returned.poll()
    assert.equal(returned.src().pathname, route)
    assert.equal(returned.src().searchParams.get('depositError'), 'success')
    assert.deepEqual(returned.src().searchParams.getAll('jwt'), ['jwt-A'])
  })

  test(`${type}: queued opening reserves the context before another operation can start`, () => {
    for (const [nextType, nextKind, nextIdProp, , nextRoute] of operations) {
      const a = tab()
      a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
      assert.equal(a.hasIframe(), false)
      const reservedSession = [...a.session.entries()]
      a.api.handleOpen(nextType, undefined, undefined, { [nextIdProp]: 'B', jwt: 'jwt-B' })
      assert.deepEqual([...a.session.entries()], reservedSession)
      a.flushMessages()
      assert.equal(a.src().pathname, route)
      assert.equal(a.src().searchParams.get(idProp), 'A')
      assert.equal(a.src().searchParams.get(callbackProp), 'A')
      assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-A'])
      const parent = new URL(Buffer.from(a.src().searchParams.get('parentUrlEncoded'), 'base64').toString())
      assert.equal(parent.searchParams.get(callbackProp), 'A')
      a.close()
      assert.equal(a.session.get(`blockmate:${kind}:A:jwt`), 'jwt-A')
      assert.equal(a.session.has(`blockmate:${nextKind}:B:jwt`), false)
      // Closing the first modal must allow another operation to open normally.
      a.api.handleOpen(nextType, undefined, undefined, { [nextIdProp]: 'B', jwt: 'jwt-B' })
      a.flushMessages()
      assert.equal(a.src().pathname, nextRoute)
      assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-B'])
    }
  })

  test(`${type}: only the owning tab receives its callback with its own JWT`, () => {
    const shared = new Map()
    const a = tab(shared)
    const b = tab(shared)
    const idle = tab(shared)
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A', lang: 'sk' })
    b.api.handleOpen(type, undefined, undefined, { [idProp]: 'B', jwt: 'jwt-B' })
    assert.equal(a.src().searchParams.get(callbackProp), 'A')
    const parent = new URL(Buffer.from(a.src().searchParams.get('parentUrlEncoded'), 'base64').toString())
    assert.equal(parent.searchParams.get(callbackProp), 'A')
    assert.equal([...shared.values()].some(value => value.includes('jwt-')), false)
    a.close(); b.close()
    // Deliberately inherit the wrong operation's sessionStorage in the popup.
    const callback = tab(shared, new Map(b.session),
      `https://merchant.example/?${callbackProp}=A&oauthConnectedAccount=A&providerName=coinbase`)
    callback.poll()
    assert.equal(callback.closeCalls, 1)
    callback.poll()
    assert.equal(callback.closeCalls, 1)
    b.poll(); idle.poll()
    assert.equal(b.hasIframe(), false)
    assert.equal(idle.hasIframe(), false)
    a.poll()
    assert.equal(a.src().pathname, route)
    assert.equal(a.src().searchParams.get('oauthConnectedAccount'), 'A')
    assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-A'])
    assert.equal(a.src().searchParams.get(idProp), 'A')
    assert.equal(a.src().searchParams.get('lang'), 'sk')
    assert.equal(shared.has(`blockmate:${kind}:A:oauth_connected_account`), false)
  })

  test(`${type}: a pending result survives an open iframe and an init message`, () => {
    const shared = new Map()
    const a = tab(shared)
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A' })
    const callback = tab(shared, new Map(),
      `https://merchant.example/?${callbackProp}=A&success=false&detail=Provider%20error#/checkout`)
    callback.poll()
    assert.equal(new URL(callback.redirects[0]).hash, '#/checkout')
    a.api.handleInit()
    a.poll()
    const resultKey = `blockmate:${kind}:A:deposit_error`
    assert.equal(shared.get(resultKey), 'Provider error')
    assert.equal(a.src().searchParams.has('depositError'), false)
    a.close(); a.poll()
    assert.equal(a.src().searchParams.get('depositError'), 'Provider error')
    assert.equal(a.src().searchParams.get(idProp), 'A')
    assert.equal(shared.has(resultKey), false)
  })

  test(`${type}: session state survives reload and old URL IDs cannot select a new operation`, () => {
    const shared = new Map()
    const a = tab(shared, new Map(), 'https://merchant.example/?deposit_id=old')
    a.api.handleOpen(type, undefined, undefined, { [idProp]: 'A', jwt: 'jwt-A', merchantDescription: 'A&B' })
    a.close()
    const reloaded = tab(shared, a.session, `https://merchant.example/?${callbackProp}=A&payment_success=true`)
    const callback = tab(shared, new Map(), `https://merchant.example/?${callbackProp}=A&success=true`)
    callback.poll(); reloaded.poll()
    assert.equal(reloaded.src().pathname, route)
    assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['jwt-A'])
    assert.equal(reloaded.src().searchParams.get('merchantDescription'), 'A&B')
    assert.equal(reloaded.src().searchParams.get('depositError'), 'success')
  })
}

test('deposit and withdrawal with the same ID do not share results', () => {
  const shared = new Map()
  const deposit = tab(shared)
  const withdrawal = tab(shared)
  deposit.api.handleOpen('deposit', undefined, undefined, { depositId: 'same', jwt: 'deposit-jwt' })
  withdrawal.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'same', jwt: 'withdrawal-jwt' })
  deposit.close(); withdrawal.close()
  tab(shared, new Map(), 'https://merchant.example/?withdrawal_id=same&oauthConnectedAccount=same').poll()
  deposit.poll(); withdrawal.poll()
  assert.equal(deposit.hasIframe(), false)
  assert.deepEqual(withdrawal.src().searchParams.getAll('jwt'), ['withdrawal-jwt'])
})

test('unscoped legacy results and JWTs are ignored by payment tabs', () => {
  const shared = new Map([['deposit_jwt', 'legacy-jwt'], ['oauth_connected_account', 'wrong'], ['deposit_error', 'success']])
  const a = tab(shared)
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'A', jwt: 'jwt-A' })
  a.close(); a.poll()
  assert.equal(a.hasIframe(), false)
  assert.equal(shared.get('oauth_connected_account'), 'wrong')
})

test('opening another operation while a modal is open does not change its session', () => {
  const a = tab()
  a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'jwt-A' })
  const before = [...a.session.entries()]
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'B', jwt: 'jwt-B' })
  assert.deepEqual([...a.session.entries()], before)
  a.close()
  assert.equal(a.session.get('blockmate:deposit:A:jwt'), 'jwt-A')
})

test('starting more than four operations does not evict another active callback', () => {
  const shared = new Map()
  tab(shared, new Map(), 'https://merchant.example/?deposit_id=A&success=true').poll()
  for (let i = 0; i < 6; i++) {
    tab(shared).api.handleOpen('deposit', undefined, undefined, { depositId: `other-${i}`, jwt: 'token' })
  }
  assert.equal(shared.get('blockmate:deposit:A:deposit_error'), 'success')
})

test('two simultaneous callbacks can be delivered in either order', () => {
  const shared = new Map()
  const a = tab(shared)
  const b = tab(shared)
  a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'jwt-A' })
  b.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'B', jwt: 'jwt-B' })
  a.close(); b.close()
  tab(shared, new Map(), 'https://merchant.example/?deposit_id=A&oauthConnectedAccount=A').poll()
  tab(shared, new Map(), 'https://merchant.example/?withdrawal_id=B&oauthConnectedAccount=B').poll()
  b.poll(); a.poll()
  assert.equal(a.src().searchParams.get('oauthConnectedAccount'), 'A')
  assert.equal(b.src().searchParams.get('oauthConnectedAccount'), 'B')
  assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-A'])
  assert.deepEqual(b.src().searchParams.getAll('jwt'), ['jwt-B'])
})

test('default JWT is persisted only in the originating session and survives reload', () => {
  const shared = new Map()
  const a = tab(shared, new Map(), undefined, { jwt: 'default-jwt' })
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'A' })
  assert.deepEqual(a.src().searchParams.getAll('jwt'), ['default-jwt'])
  a.close()
  tab(shared, new Map(), 'https://merchant.example/?withdrawal_id=A&success=true').poll()
  const reloaded = tab(shared, a.session)
  reloaded.poll()
  assert.deepEqual(reloaded.src().searchParams.getAll('jwt'), ['default-jwt'])
  assert.equal([...shared.values()].includes('default-jwt'), false)
})

test('payment results are published once even while navigation is pending', () => {
  const shared = new Map()
  const a = tab(shared)
  a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'token' })
  a.close()
  const callback = tab(shared, new Map(), 'https://merchant.example/?deposit_id=A&success=true')
  callback.poll(); a.poll()
  assert.equal(shared.has('blockmate:deposit:A:deposit_error'), false)
  callback.poll()
  assert.equal(shared.has('blockmate:deposit:A:deposit_error'), false)
  assert.equal(callback.redirects.length, 1)
})

test('expired callbacks are removed without evicting recent callbacks', () => {
  const shared = new Map([
    ['blockmate:deposit:old:deposit_error', 'success'],
    ['blockmate:deposit:old:deposit_error__ts', String(Date.now() - 31 * 60 * 1000)],
    ['blockmate:withdrawal:recent:oauth_connected_account', 'recent'],
    ['blockmate:withdrawal:recent:oauth_connected_account__ts', String(Date.now())]
  ])
  tab(shared).api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'A', jwt: 'token' })
  assert.equal(shared.has('blockmate:deposit:old:deposit_error'), false)
  assert.equal(shared.get('blockmate:withdrawal:recent:oauth_connected_account'), 'recent')
})

test('payment IDs are required before any shared payment state is written', () => {
  const a = tab()
  assert.throws(() => a.api.handleOpen('withdrawal', undefined, undefined, { jwt: 'token' }), /withdrawalId/)
  assert.equal(a.shared.size, 0)
  assert.equal(a.session.size, 0)
})

test('postMessage failure releases the opening reservation', () => {
  const a = tab()
  a.failNextPostMessage()
  assert.throws(() => a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'jwt-A' }), /postMessage failed/)
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'B', jwt: 'jwt-B' })
  a.flushMessages()
  assert.equal(a.src().searchParams.get('withdrawalId'), 'B')
  assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-B'])
})

test('iframe creation failure releases the opening reservation', () => {
  const a = tab()
  a.failNextIframeCreation()
  a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'jwt-A' })
  assert.throws(() => a.flushMessages(), /iframe creation failed/)
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'B', jwt: 'jwt-B' })
  a.flushMessages()
  assert.equal(a.src().searchParams.get('withdrawalId'), 'B')
  assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-B'])
})

test('a former callback tab can explicitly start and resume a new operation', () => {
  const shared = new Map()
  const session = new Map([['bm_link_callback_tab', 'true']])
  const formerCallback = tab(shared, session)
  formerCallback.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'new', jwt: 'new-jwt' })
  formerCallback.flushMessages()
  assert.equal(session.has('bm_link_callback_tab'), false)
  formerCallback.close()
  tab(shared, new Map(), 'https://merchant.example/?withdrawal_id=new&success=true').poll()
  formerCallback.poll()
  assert.equal(formerCallback.src().searchParams.get('depositError'), 'success')
  assert.deepEqual(formerCallback.src().searchParams.getAll('jwt'), ['new-jwt'])
})

test('close requires the current source and trusted origin; numeric operation IDs are accepted', () => {
  const a = tab()
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: '42', jwt: 'token' })
  const currentWindow = a.iframeWindow()
  a.receive({}, { type: 'close', operationId: 42 })
  a.receive(null, { type: 'close', operationId: 42 })
  a.receive(currentWindow, { type: 'close', operationId: 42 }, 'https://untrusted.example')
  assert.equal(a.hasIframe(), true)
  assert.equal(a.events.length, 0)
  a.receive(currentWindow, { type: 'close', operationId: 42 })
  assert.equal(a.hasIframe(), false)
  assert.equal(a.events.length, 1)
  assert.equal(a.events[0].detail.operation_id, 42)
})

test('reinitialization discards a canceled opening without requiring a replacement', () => {
  const a = tab()
  a.api.handleOpen('deposit', undefined, undefined, { depositId: 'A', jwt: 'jwt-A' })
  a.api.destroyLinkModal()
  a.api.createLinkModal({})
  a.flushMessages()
  assert.equal(a.hasIframe(), false)
  assert.equal(a.hasSpinner(), false)
  assert.equal(a.events.length, 0)
  a.api.handleOpen('withdrawal', undefined, undefined, { withdrawalId: 'B', jwt: 'jwt-B' })
  a.flushMessages()
  assert.equal(a.src().searchParams.get('withdrawalId'), 'B')
  assert.deepEqual(a.src().searchParams.getAll('jwt'), ['jwt-B'])
})
