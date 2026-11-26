import { Buffer } from 'buffer'

type LinkQueryValue = string | number | boolean

export interface LinkExtraUrlParams
  extends Record<string, LinkQueryValue | null | undefined> {
  depositId?: string
  withdrawalId?: string
  jwt?: string
  lang?: string
}

export interface LinkClosePayload {
  endResult?: string
  operationId?: string | number
}

export interface BlockmateCloseEventDetail {
  endResult?: string
  url?: string
  origin?: string
  operation_id?: string | number
}

export type LinkCleanupAction = () => void
export type LinkCleanupActions = Partial<Record<string, LinkCleanupAction>>

export interface CreateLinkModalOptions {
  jwt?: string
  url?: string
  cleanupActions?: LinkCleanupActions
  additionalUrlParams?: LinkExtraUrlParams | null
  pollingTimeoutMs?: number
}

type BlockmateMessageData = {
  type?: string
  openRequestId?: number
  accountId?: string
  oauthConnectedAccount?: string
  extraUrlParams?: LinkExtraUrlParams
  endResult?: string
  operationId?: string | number
  inNewTab?: boolean
  targetUrl?: string
  url?: string
}

const EVENT_MESSAGES = {
  linkConnect: ``,
  close: 'blockmate-iframe-close',
  redirect: 'redirect',
  redirectClose: 'redirect-close',
  deposit: 'deposit-exchange',
  directDeposit: 'deposit-wallet-connect',
  withdrawal: 'withdrawal-exchange',
  directWithdrawal: 'withdrawal-wallet-connect',
} as const

export type LinkMessageType = keyof typeof EVENT_MESSAGES
type IncomingMessageType = LinkMessageType | 'init'

export interface BlockmateLinkGlobal {
  handleOpen: typeof handleOpen
  handleClose: typeof handleClose
  handleRedirect: typeof handleRedirect
  handleCloseRedirect: typeof handleCloseRedirect
  createLinkModal: typeof createLinkModal
  destroyLinkModal: typeof destroyLinkModal
  handleInit: typeof handleInit
  BLOCKMATE_CLOSE_EVENT_NAME: typeof BLOCKMATE_CLOSE_EVENT_NAME
}

interface LinkOperation {
  kind: 'deposit' | 'withdrawal'
  id: string
}

interface BlockmateLinkRuntime {
  activeOperation: LinkOperation | null
  opening: boolean
  openRequestId: number
  depositSuccessIntervalId: number | null
  localStorageIntervalId: number | null
  oauthSuccessIntervalId: number | null
}

type RuntimeWindow = Window &
  typeof globalThis & {
    Buffer?: typeof Buffer
    __blockmateLinkRuntime?: BlockmateLinkRuntime
  }

declare global {
  interface Window {
    BlockmateLink?: BlockmateLinkGlobal
  }
}

const runtimeWindow = window as RuntimeWindow
runtimeWindow.Buffer = runtimeWindow.Buffer || Buffer

const TRUSTED_ORIGINS = [
  'https://link.blockmate.io',
  'https://link-dev-ovh.blockmate.io',
  'https://link-cs.blockmate.io',
  'http://localhost:3000'
]

const OPERATION_SESSION_KEY = 'bm_link_operation'
const CALLBACK_TAB_SESSION_KEY = 'bm_link_callback_tab'
const TAB_ID_PREFIX = 'blockmate'
const KEY_TIMESTAMP_SUFFIX = '__ts'
const CALLBACK_TTL_MS = 30 * 60 * 1000

const OAUTH_QUERY_PARAM = 'oauthConnectedAccount'
const OAUTH_LOCAL_STORAGE_KEY = 'oauth_connected_account'
const DEPOSIT_OAUTH_SUCCESS_STEP = 'oauth_success'
const DEPOSIT_ID_PARAM = 'deposit_id'
const WITHDRAWAL_ID_PARAM = 'withdrawal_id'
const DEPOSIT_SUCCESS_PARAM = 'success'
const DEPOSIT_SUCCESS_PARAM_FOR_MERCHANT = 'payment_success'
const DEPOSIT_ERROR_STORAGE_KEY = 'deposit_error'
const JWT_SESSION_KEY = 'jwt'
const JWT_OVERRIDE_SESSION_KEY = 'jwt_override'
const LANG_SESSION_KEY = 'lang'
const MODAL_TYPE_SESSION_KEY = 'modal_type'
const EXTRA_PARAMS_SESSION_KEY = 'extra_url_params'
export const BLOCKMATE_CLOSE_EVENT_NAME = 'blockmate:close'
const LINK_IFRAME_ID = 'link-iframe'
const SPINNER_ID = 'iframe-loading-spinner'
const REDIRECT_RECOVERY_ID = 'blockmate-redirect-recovery'

const hasOwn = <T extends object>(
  object: T,
  key: PropertyKey
): key is keyof T => Object.prototype.hasOwnProperty.call(object, key)

const isLinkMessageType = (value: unknown): value is LinkMessageType =>
  typeof value === 'string' && hasOwn(EVENT_MESSAGES, value)

const isIncomingMessageType = (value: unknown): value is IncomingMessageType =>
  value === 'init' || isLinkMessageType(value)

const getCallbackOperation = (): LinkOperation | null => {
  const params = new URLSearchParams(window.location.search)
  const withdrawalId = params.get(WITHDRAWAL_ID_PARAM)
  if (withdrawalId) return { kind: 'withdrawal', id: withdrawalId }
  const depositId = params.get(DEPOSIT_ID_PARAM)
  return depositId ? { kind: 'deposit', id: depositId } : null
}

const getOwnedOperation = (): LinkOperation | null => {
  const active = runtimeWindow.__blockmateLinkRuntime?.activeOperation
  if (active) return active
  try {
    const saved = JSON.parse(sessionStorage.getItem(OPERATION_SESSION_KEY) || 'null')
    if (
      saved &&
      ['deposit', 'withdrawal'].includes(saved.kind) &&
      typeof saved.id === 'string' &&
      saved.id
    ) {
      return { kind: saved.kind, id: saved.id }
    }
    return null
  } catch {
    return null
  }
}

const operationKey = (operation: LinkOperation): string =>
  `${operation.kind}:${operation.id}`

const getTabId = (): string | null => {
  const operation = getOwnedOperation()
  return operation ? operationKey(operation) : null
}

const getNamespacedKey = (key: string, tabId: string | null): string => {
  return tabId ? `${TAB_ID_PREFIX}:${tabId}:${key}` : key
}

const getSessionStorageItem = (key: string): string | null =>
  sessionStorage.getItem(getNamespacedKey(key, getTabId()))

const setSessionStorageItem = (key: string, value: string): void => {
  sessionStorage.setItem(getNamespacedKey(key, getTabId()), value)
}

const resolveJwt = (defaultJwt?: string): string | undefined => {
  const storedJwt = getSessionStorageItem(JWT_SESSION_KEY)
  if (storedJwt && getSessionStorageItem(JWT_OVERRIDE_SESSION_KEY) === 'true') {
    return storedJwt
  }
  return defaultJwt || storedJwt || undefined
}

const getLocalStorageItem = (key: string): string | null => {
  const tabId = getTabId()
  const storageKey = getNamespacedKey(key, tabId)
  return localStorage.getItem(storageKey)
}

const setLocalStorageItem = (
  key: string,
  value: string,
  operation: LinkOperation | null
): void => {
  const tabId = operation ? operationKey(operation) : null
  const storageKey = getNamespacedKey(key, tabId)
  localStorage.setItem(storageKey, value)
  if (tabId) {
    localStorage.setItem(
      `${storageKey}${KEY_TIMESTAMP_SUFFIX}`,
      String(Date.now())
    )
  }
}

const removeLocalStorageItem = (key: string): void => {
  const tabId = getTabId()
  const storageKey = getNamespacedKey(key, tabId)
  localStorage.removeItem(storageKey)
  if (tabId) {
    localStorage.removeItem(`${storageKey}${KEY_TIMESTAMP_SUFFIX}`)
  }
}

const cleanupExpiredCallbacks = (): void => {
  try {
    const namespacedPrefix = `${TAB_ID_PREFIX}:`
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i)
      if (!key) {
        continue
      }
      if (
        key.startsWith(namespacedPrefix) &&
        key.endsWith(KEY_TIMESTAMP_SUFFIX)
      ) {
        const timestampValue = Number(localStorage.getItem(key))
        const valueKey = key.slice(0, -KEY_TIMESTAMP_SUFFIX.length)
        if (
          (valueKey.endsWith(`:${OAUTH_LOCAL_STORAGE_KEY}`) ||
            valueKey.endsWith(`:${DEPOSIT_ERROR_STORAGE_KEY}`)) &&
          Number.isFinite(timestampValue) &&
          Date.now() - timestampValue > CALLBACK_TTL_MS
        ) {
          localStorage.removeItem(valueKey)
          localStorage.removeItem(key)
        }
      }
    }
  } catch (error) {
    // no-op
  }
}

const getRuntime = (): BlockmateLinkRuntime => {
  if (!runtimeWindow.__blockmateLinkRuntime) {
    runtimeWindow.__blockmateLinkRuntime = {
      activeOperation: null,
      opening: false,
      openRequestId: 0,
      depositSuccessIntervalId: null,
      localStorageIntervalId: null,
      oauthSuccessIntervalId: null
    }
  }

  return runtimeWindow.__blockmateLinkRuntime
}

export const destroyLinkModal = (): void => {
  const runtime = getRuntime()
  runtime.opening = false
  runtime.openRequestId += 1

  if (runtime.depositSuccessIntervalId !== null) {
    window.clearInterval(runtime.depositSuccessIntervalId)
    runtime.depositSuccessIntervalId = null
  }
  if (runtime.oauthSuccessIntervalId !== null) {
    window.clearInterval(runtime.oauthSuccessIntervalId)
    runtime.oauthSuccessIntervalId = null
  }
  if (runtime.localStorageIntervalId !== null) {
    window.clearInterval(runtime.localStorageIntervalId)
    runtime.localStorageIntervalId = null
  }

  if (window.onmessage) {
    window.onmessage = null
  }

  const iframe = document.getElementById(LINK_IFRAME_ID)
  iframe?.remove()

  const spinner = document.getElementById(SPINNER_ID)
  spinner?.remove()
  document.getElementById(REDIRECT_RECOVERY_ID)?.remove()
}

export const handleOpen = (
  message: LinkMessageType | string = 'linkConnect',
  accountId?: string,
  oauthConnectedAccount?: string,
  extraUrlParams?: LinkExtraUrlParams | null
): void => {
  if (!isLinkMessageType(message)) {
    message = 'linkConnect'
  }
  const runtime = getRuntime()
  if (runtime.opening || document.getElementById(LINK_IFRAME_ID)) return
  cleanupExpiredCallbacks()
  const isWithdrawal = message === 'withdrawal' || message === 'directWithdrawal'
  const isPayment = isWithdrawal || message === 'deposit' || message === 'directDeposit'
  const operationId = isWithdrawal ? extraUrlParams?.withdrawalId : extraUrlParams?.depositId
  if (isPayment && !operationId) {
    throw new Error('A depositId or withdrawalId is required to open a payment')
  }
  const operation: LinkOperation | null = operationId
    ? { kind: isWithdrawal ? 'withdrawal' : 'deposit', id: operationId }
    : null
  // Reserve the modal before postMessage queues its asynchronous delivery.
  runtime.opening = true
  const openRequestId = ++runtime.openRequestId
  try {
    // An explicit new operation makes this tab an owner again.
    sessionStorage.removeItem(CALLBACK_TAB_SESSION_KEY)
    runtime.activeOperation = operation
    if (operation) {
      sessionStorage.setItem(OPERATION_SESSION_KEY, JSON.stringify(operation))
    } else {
      sessionStorage.removeItem(OPERATION_SESSION_KEY)
    }
    if (extraUrlParams?.jwt) {
      setSessionStorageItem(JWT_SESSION_KEY, extraUrlParams.jwt)
      setSessionStorageItem(JWT_OVERRIDE_SESSION_KEY, 'true')
    } else {
      sessionStorage.removeItem(getNamespacedKey(JWT_OVERRIDE_SESSION_KEY, getTabId()))
    }
    if (extraUrlParams?.lang) {
      setSessionStorageItem(LANG_SESSION_KEY, extraUrlParams.lang)
    }
    const storedLang = getSessionStorageItem(LANG_SESSION_KEY)
    const mergedExtraUrlParams = {
      ...(extraUrlParams ?? {})
    }
    if (!hasOwn(mergedExtraUrlParams, 'lang') && storedLang) {
      mergedExtraUrlParams.lang = storedLang
    }
    setSessionStorageItem(MODAL_TYPE_SESSION_KEY, message)
    const { jwt: _jwt, ...resumeParams } = mergedExtraUrlParams
    setSessionStorageItem(EXTRA_PARAMS_SESSION_KEY, JSON.stringify(resumeParams))
    window.parent.postMessage(
      {
        type: message,
        openRequestId,
        accountId,
        oauthConnectedAccount,
        extraUrlParams: mergedExtraUrlParams
      },
      '*'
    )
  } catch (error) {
    runtime.opening = false
    throw error
  }
}

export const handleClose = (
  closePayload?: LinkClosePayload | string
): void => {
  let endResult: string | undefined
  let operationId: string | number | undefined

  if (closePayload && typeof closePayload === 'object') {
    endResult = closePayload.endResult
    operationId = closePayload.operationId
  } else {
    endResult = closePayload
  }

  window.parent.postMessage({ type: 'close', endResult, operationId }, '*')
}

export const handleRedirect = (
  targetUrl: string,
  inNewTab = false
): void => {
  window.parent.postMessage({ type: 'redirect', targetUrl, inNewTab }, '*')
}

export const handleCloseRedirect = (): void => {
  window.parent.postMessage({ type: 'redirectClose' }, '*')
}

export const handleInit = (): void => {
  window.parent.postMessage({ type: 'init' }, '*')
}

export const createLinkModal = ({
  jwt,
  url = 'https://link.blockmate.io/',
  cleanupActions = {},
  additionalUrlParams = null,
  pollingTimeoutMs = 1000
}: CreateLinkModalOptions): void => {
  const body = document.body
  if (!body) {
    return
  }
  const runtime = getRuntime()

  destroyLinkModal()

  let activeJwt = resolveJwt(jwt)
  if (activeJwt) setSessionStorageItem(JWT_SESSION_KEY, activeJwt)
  let redirectWindow: Window | null = null
  let blockedRedirect: {
    event: MessageEvent<BlockmateMessageData>
    closeEvent: MessageEvent<BlockmateMessageData> | null
  } | null = null

  const clearRedirectRecovery = (): void => {
    blockedRedirect = null
    document.getElementById(REDIRECT_RECOVERY_ID)?.remove()
  }

  const emitCloseEvent = (
    event: Pick<MessageEvent<BlockmateMessageData>, 'data' | 'origin'>
  ): void => {
    const operationId = event?.data?.operationId || undefined

    const detail: BlockmateCloseEventDetail = {
      endResult: event?.data?.endResult,
      url: event?.data?.url,
      origin: event?.origin,
      operation_id: operationId || undefined
    }

    try {
      window.dispatchEvent(
        new CustomEvent<BlockmateCloseEventDetail>(BLOCKMATE_CLOSE_EVENT_NAME, {
          detail
        })
      )
    } catch (error) {
      // Support older browsers that do not implement the CustomEvent constructor.
      const customEvent =
        document.createEvent('CustomEvent') as CustomEvent<BlockmateCloseEventDetail>
      customEvent.initCustomEvent(
        BLOCKMATE_CLOSE_EVENT_NAME,
        false,
        false,
        detail
      )
      window.dispatchEvent(customEvent)
    }
  }

  let oauthCallbackPublished = false
  const startOauthSuccessPolling = (): void => {
    runtime.oauthSuccessIntervalId = window.setInterval(() => {
      const params = new URLSearchParams(window.location.search)
      const maybeOauthConnectedAccount = params.get(OAUTH_QUERY_PARAM)
      if (maybeOauthConnectedAccount && !oauthCallbackPublished) {
        const callbackOperation = getCallbackOperation()
        // A callback may inherit sessionStorage from its opener. Address the
        // result using the callback URL, never that inherited operation.
        if (
          !callbackOperation &&
          getSessionStorageItem(MODAL_TYPE_SESSION_KEY) !== 'linkConnect'
        ) return
        setLocalStorageItem(
          OAUTH_LOCAL_STORAGE_KEY,
          maybeOauthConnectedAccount,
          callbackOperation
        )
        const ownedOperation = getOwnedOperation()
        const returnsToOwner =
          sessionStorage.getItem(CALLBACK_TAB_SESSION_KEY) !== 'true' &&
          (callbackOperation
            ? ownedOperation !== null &&
              operationKey(ownedOperation) === operationKey(callbackOperation)
            : getSessionStorageItem(MODAL_TYPE_SESSION_KEY) === 'linkConnect')
        if (returnsToOwner) {
          // A same-tab redirect has no other owner waiting for this result.
          // Remove the callback parameter so this tab can resume via polling.
          const returnUrl = new URL(window.location.href)
          returnUrl.searchParams.delete(OAUTH_QUERY_PARAM)
          window.history.replaceState(window.history.state, '', returnUrl.href)
        } else {
          window.close()
        }
        oauthCallbackPublished = true
      }
    }, pollingTimeoutMs)
  }

  let paymentCallbackPublished = false
  const startDepositSuccessPolling = (): void => {
    runtime.depositSuccessIntervalId = window.setInterval(() => {
      const params = new URLSearchParams(window.location.search)
      const callbackOperation = getCallbackOperation()
      const maybeSuccessParam = String(
        params.get(DEPOSIT_SUCCESS_PARAM)
      ).toLowerCase()
      if (
        paymentCallbackPublished ||
        !callbackOperation ||
        !['true', 'false'].includes(maybeSuccessParam)
      ) {
        return
      }
      if (maybeSuccessParam === 'true') {
        setLocalStorageItem(
          DEPOSIT_ERROR_STORAGE_KEY,
          'success',
          callbackOperation
        )
      } else if (maybeSuccessParam === 'false') {
        const detailParam = params.get('detail')
        setLocalStorageItem(
          DEPOSIT_ERROR_STORAGE_KEY,
          String(detailParam),
          callbackOperation
        )
      }
      paymentCallbackPublished = true
      params.delete(DEPOSIT_SUCCESS_PARAM)
      params.delete('detail')
      params.set(DEPOSIT_SUCCESS_PARAM_FOR_MERCHANT, maybeSuccessParam)
      const returnUrl = new URL(window.location.href)
      returnUrl.search = params.toString()
      window.location.replace(returnUrl.href)
    }, pollingTimeoutMs)
  }

  // For oauth
  const startLocalStoragePolling = (): void => {
    runtime.localStorageIntervalId = window.setInterval(() => {
      const currentUrl = new URL(window.location.href)
      // Callback tabs only publish results; only the originating tab resumes.
      if (
        sessionStorage.getItem(CALLBACK_TAB_SESSION_KEY) === 'true' ||
        currentUrl.searchParams.has(OAUTH_QUERY_PARAM) ||
        currentUrl.searchParams.has(DEPOSIT_SUCCESS_PARAM)
      ) return
      const modalType = getSessionStorageItem(MODAL_TYPE_SESSION_KEY)
      if (!isLinkMessageType(modalType)) return
      if (modalType !== 'linkConnect' && !getOwnedOperation()) return
      if (runtime.opening || document.getElementById(LINK_IFRAME_ID)) return
      const oauthConnectedAccount = getLocalStorageItem(
        OAUTH_LOCAL_STORAGE_KEY
      )
      const depositError = getLocalStorageItem(DEPOSIT_ERROR_STORAGE_KEY)
      if (!oauthConnectedAccount && depositError === null) return
      const resumeUrl = new URL(EVENT_MESSAGES[modalType], url)
      const savedParams = getSessionStorageItem(EXTRA_PARAMS_SESSION_KEY)
      if (savedParams) {
        const extraParams = JSON.parse(savedParams) as LinkExtraUrlParams
        for (const [key, value] of Object.entries(extraParams)) {
          if (value !== undefined && value !== null && value !== '') {
            resumeUrl.searchParams.append(key, String(value))
          }
        }
      }
      if (typeof depositError === 'string') {
        createIframe(
          resumeUrl.href,
          undefined,
          undefined,
          undefined,
          depositError
        )
        removeLocalStorageItem(DEPOSIT_ERROR_STORAGE_KEY)
      } else if (oauthConnectedAccount) {
        const step = modalType === 'deposit' || modalType === 'withdrawal'
          ? DEPOSIT_OAUTH_SUCCESS_STEP : undefined
        createIframe(
          resumeUrl.href,
          undefined,
          oauthConnectedAccount,
          step,
          undefined
        )
        removeLocalStorageItem(OAUTH_LOCAL_STORAGE_KEY)
      }
    }, pollingTimeoutMs)
  }

  const createSpinner = (): void => {
    const spinnerWrapper = document.createElement('div')
    spinnerWrapper.setAttribute('id', SPINNER_ID)
    spinnerWrapper.setAttribute(
      'style',
      `
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        z-index: 101;
      `
    )

    const spinner = document.createElement('div')
    spinner.setAttribute(
      'style',
      `
        width: 48px;
        height: 48px;
        border: 6px solid rgba(255, 255, 255, 0.3);
        border-top-color: white;
        border-radius: 50%;
        animation: spin 1s linear infinite;
      `
    )

    spinnerWrapper.appendChild(spinner)
    body.appendChild(spinnerWrapper)

    const style = document.createElement('style')
    style.innerHTML = `
      @keyframes spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
    `
    document.head.appendChild(style)
  }

  const iframeStyle =
    'display:block; position:fixed; width:100%; height:100%; z-index:100; border:none; top:0; right:0; background-color: rgba(0, 0, 0, 0.55);'

  const createIframe = (
    iframeUrl: string,
    accountId?: string,
    oauthConnectedAccount?: string,
    step?: string,
    depositError?: string,
    includeDefaultJwt = true
  ): void => {
    const existingIframe = document.getElementById(LINK_IFRAME_ID)
    if (!existingIframe) {
      createSpinner()
      const parsedIframeUrl = new URL(iframeUrl)
      const parentUrl = new URL(window.location.href)
      const operation = getOwnedOperation()
      const operationIdParam = operation?.kind === 'withdrawal'
        ? WITHDRAWAL_ID_PARAM : DEPOSIT_ID_PARAM
      if (operation) {
        parentUrl.searchParams.delete(DEPOSIT_ID_PARAM)
        parentUrl.searchParams.delete(WITHDRAWAL_ID_PARAM)
        parentUrl.searchParams.set(operationIdParam, operation.id)
      }
      const parentUrlEncoded = Buffer.from(parentUrl.toString()).toString(
        'base64'
      )
      const token = includeDefaultJwt
        ? activeJwt || getSessionStorageItem(JWT_SESSION_KEY)
        : undefined
      const storedLang = getSessionStorageItem(LANG_SESSION_KEY)
      const mergedAdditionalUrlParams: LinkExtraUrlParams = {
        ...(additionalUrlParams ?? {})
      }
      if (parsedIframeUrl.searchParams.has('lang')) {
        delete mergedAdditionalUrlParams.lang
      } else if (
        !hasOwn(mergedAdditionalUrlParams, 'lang') &&
        storedLang
      ) {
        mergedAdditionalUrlParams.lang = storedLang
      }
      const params = new URLSearchParams(window.location.search)
      const providerNameParam = params.get('providerName')
      if (operation && !parsedIframeUrl.searchParams.has(operationIdParam)) {
        mergedAdditionalUrlParams[operationIdParam] = operation.id
      }
      if (operation) {
        const idParam = operation.kind === 'withdrawal' ? 'withdrawalId' : 'depositId'
        if (!parsedIframeUrl.searchParams.has(idParam)) {
          mergedAdditionalUrlParams[idParam] = operation.id
        }
      }
      const urlParamsArray: Array<[string, LinkQueryValue | null | undefined]> = [
        ['jwt', token],
        ['accountId', accountId],
        ['step', step],
        ['depositError', depositError],
        ['providerName', providerNameParam],
        ['parentUrlEncoded', parentUrlEncoded],
        ...Object.entries(mergedAdditionalUrlParams)
      ]
      for (const [key, value] of urlParamsArray) {
        if (value !== undefined && value !== null && value !== '') {
          parsedIframeUrl.searchParams.append(key, String(value))
        }
      }
      if (oauthConnectedAccount) {
        parsedIframeUrl.searchParams.append(
          OAUTH_QUERY_PARAM,
          oauthConnectedAccount
        )
      }

      const iframe = document.createElement('iframe')
      iframe.setAttribute('src', parsedIframeUrl.href)
      iframe.setAttribute('style', iframeStyle)
      iframe.setAttribute('id', LINK_IFRAME_ID)
      iframe.setAttribute('allow', 'camera') // For QR-code scanning

      iframe.addEventListener('load', () => {
        const spinner = document.getElementById(SPINNER_ID)
        if (spinner) spinner.remove()
      })

      body.appendChild(iframe)
    }
  }

  const removeIframe = (
    event: Pick<MessageEvent<BlockmateMessageData>, 'data' | 'origin'>
  ): void => {
    clearRedirectRecovery()
    const iframe = document.getElementById(LINK_IFRAME_ID)
    if (iframe) {
      iframe.remove()
    }
    document.getElementById(SPINNER_ID)?.remove()
    if (event.data.url) {
      window.location.assign(event.data.url)
    }

    const endResult = event?.data?.endResult
    if (endResult && cleanupActions[endResult]) {
      cleanupActions[endResult]()
    }
    emitCloseEvent(event)
  }

  const openRedirectWindow = (targetUrl: string): boolean => {
    // Mark the same-origin tab before navigating to the provider.
    try {
      redirectWindow = window.open('about:blank', '_blank')
      if (!redirectWindow) return false
      redirectWindow.sessionStorage.setItem(CALLBACK_TAB_SESSION_KEY, 'true')
      redirectWindow.location.replace(targetUrl)
      return true
    } catch {
      redirectWindow?.close()
      redirectWindow = null
      return false
    }
  }

  const showRedirectRecovery = (event: MessageEvent<BlockmateMessageData>): void => {
    const closeEvent = blockedRedirect?.closeEvent ?? null
    blockedRedirect = { event, closeEvent }
    document.getElementById(REDIRECT_RECOVERY_ID)?.remove()
    const recovery = document.createElement('div')
    recovery.setAttribute('id', REDIRECT_RECOVERY_ID)
    recovery.setAttribute('role', 'alert')
    recovery.setAttribute('style',
      'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:102;' +
      'box-sizing:border-box;width:calc(100% - 32px);max-width:480px;padding:16px;' +
      'background:white;color:#111;border:1px solid #ccc;border-radius:8px;' +
      'box-shadow:0 4px 16px #0003;font:16px/1.5 sans-serif;')
    const lang = getSessionStorageItem(LANG_SESSION_KEY) || additionalUrlParams?.lang || ''
    const isSlovak = lang.toLowerCase().startsWith('sk')
    const message = document.createElement('p')
    message.textContent = isSlovak
      ? 'Prehliadač zablokoval okno poskytovateľa. Otvoríte ho tlačidlom Pokračovať.'
      : 'Your browser blocked the provider window. Select Continue to open it.'
    const retry = document.createElement('button')
    retry.setAttribute('type', 'button')
    retry.textContent = isSlovak ? 'Pokračovať' : 'Continue'
    retry.addEventListener('click', () => {
      const pending = blockedRedirect
      const iframe = document.getElementById(LINK_IFRAME_ID) as HTMLIFrameElement | null
      if (!pending || iframe?.contentWindow !== pending.event.source) return
      const targetUrl = pending.event.data.targetUrl
      // Run directly in the click handler, preserving browser user activation.
      if (!targetUrl || !openRedirectWindow(targetUrl)) return
      const pendingClose = pending.closeEvent
      clearRedirectRecovery()
      if (pendingClose) removeIframe(pendingClose)
    })
    const dismiss = document.createElement('button')
    dismiss.setAttribute('type', 'button')
    dismiss.textContent = isSlovak ? 'Zavrieť' : 'Close'
    dismiss.addEventListener('click', () => {
      const pending = blockedRedirect
      if (!pending) return
      // Closing an uncompleted provider redirect does not establish failure.
      removeIframe(pending.closeEvent ?? {
        origin: pending.event.origin,
        data: { endResult: 'redirect', operationId: getOwnedOperation()?.id }
      })
    })
    recovery.appendChild(message)
    recovery.appendChild(retry)
    recovery.appendChild(dismiss)
    body.appendChild(recovery)
    retry.focus()
  }

  startDepositSuccessPolling()
  startOauthSuccessPolling()
  startLocalStoragePolling()

  window.onmessage = function (event: MessageEvent<BlockmateMessageData>) {
    const eventType = event.data?.type
    if (!isIncomingMessageType(eventType)) {
      return null
    }

    // Only the current iframe may close or redirect its active operation.
    if (['close', 'redirect', 'redirectClose'].includes(eventType)) {
      if (!TRUSTED_ORIGINS.includes(event.origin)) {
        return null
      }
      const iframe = document.getElementById(LINK_IFRAME_ID) as HTMLIFrameElement | null
      if (!iframe?.contentWindow || event.source !== iframe.contentWindow) {
        return null
      }
      const operation = getOwnedOperation()
      if (
        operation &&
        event.data.operationId != null &&
        String(event.data.operationId) !== operation.id
      ) {
        return null
      }
    }

    if (eventType === 'init') {
      return null
    } else if (eventType === 'close') {
      if (blockedRedirect) {
        blockedRedirect.closeEvent = event
        return null
      }
      if (activeJwt) {
        setSessionStorageItem(JWT_SESSION_KEY, activeJwt)
      }
      removeIframe(event)
    } else if (eventType === 'redirect') {
      const targetUrl = event.data.targetUrl
      if (!targetUrl) {
        return null
      }
      if (activeJwt) {
        setSessionStorageItem(JWT_SESSION_KEY, activeJwt)
      }
      if (event.data.inNewTab) {
        if (!openRedirectWindow(targetUrl)) {
          showRedirectRecovery(event)
          return null
        }
        const pendingClose = blockedRedirect?.closeEvent
        clearRedirectRecovery()
        if (pendingClose) removeIframe(pendingClose)
      } else {
        clearRedirectRecovery()
        redirectWindow = null
        window.location.assign(targetUrl)
      }
    } else if (eventType === 'redirectClose') {
      if (redirectWindow && !redirectWindow.closed) {
        redirectWindow.close()
      }
      redirectWindow = null
    } else {
      // A queued self-message may outlive destroyLinkModal and a subsequent
      // initialization. Ignore it before touching JWTs or the opening lock.
      if (
        event.source === window &&
        event.data.openRequestId !== undefined &&
        (!runtime.opening || event.data.openRequestId !== runtime.openRequestId)
      ) {
        return null
      }
      try {
        const iframeUrl = new URL(EVENT_MESSAGES[eventType], url)
        for (const [key, value] of Object.entries(event.data.extraUrlParams ?? {})) {
          if (value !== undefined && value !== null && value !== '') {
            iframeUrl.searchParams.append(key, String(value))
          }
        }
        const includeDefaultJwt = !event.data.extraUrlParams?.jwt
        if (!document.getElementById(LINK_IFRAME_ID)) {
          activeJwt =
            event.data.extraUrlParams?.jwt ||
            resolveJwt(jwt)
          if (activeJwt) setSessionStorageItem(JWT_SESSION_KEY, activeJwt)
        }
        createIframe(
          iframeUrl.href,
          event.data?.accountId,
          event.data?.oauthConnectedAccount,
          undefined,
          undefined,
          includeDefaultJwt
        )
      } finally {
        runtime.opening = false
      }
    }
  }
}

if (typeof window !== 'undefined') {
  window.BlockmateLink = {
    handleOpen,
    handleClose,
    handleRedirect,
    handleCloseRedirect,
    createLinkModal,
    destroyLinkModal,
    handleInit,
    BLOCKMATE_CLOSE_EVENT_NAME
  }
}
