'use strict'
// Page side of the fork RPC: forkRpc(cmd, args) -> Promise<result>.

/* global forki18n */

;(() => {
  const TIMEOUT = 20000 // bypassStart may wait for a proxy check
  /** @type {any} */
  let port = null
  let rid = 0
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, timer: number }>} */
  const pending = new Map()

  /** @param {Error} err */
  function rejectAll (err) {
    for (const p of pending.values()) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    pending.clear()
  }

  function connect () {
    const p = browser.runtime.connect({ name: 'fork' })
    p.onMessage.addListener((/** @type {any} */ reply) => {
      if (!reply || typeof reply.rid !== 'number') return
      const w = pending.get(reply.rid)
      if (!w) return
      pending.delete(reply.rid)
      clearTimeout(w.timer)
      if (reply.ok) w.resolve(reply.result)
      else w.reject(new Error(String(reply.error || forki18n.t('client.unknownError'))))
    })
    p.onDisconnect.addListener(() => {
      if (port === p) port = null
      rejectAll(new Error(forki18n.t('client.disconnected')))
    })
    return p
  }

  /** @param {string} cmd @param {any} [args] @returns {Promise<any>} */
  function forkRpc (cmd, args) {
    return new Promise((resolve, reject) => {
      try {
        if (!port) port = connect()
        const id = ++rid
        const timer = window.setTimeout(() => {
          pending.delete(id)
          reject(new Error(forki18n.t('client.noAnswer')))
        }, TIMEOUT)
        pending.set(id, { resolve, reject, timer })
        port.postMessage({ rid: id, cmd, args: args || {} })
      } catch (e) {
        port = null
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  globalThis.forkRpc = forkRpc
})()
