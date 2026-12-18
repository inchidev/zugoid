import { getQuery, getRouterParam, type H3Event } from 'h3'
import { z } from 'zod'
import type { AppPackage } from '../../shared/app-package'
import { parseBody } from './validate'

export function appRequest(event: H3Event) {
  const query = parseBody(z.object({ version: z.coerce.number().int().positive(), preview: z.literal('1').optional() }).strict(), getQuery(event))
  return { appId: getRouterParam(event, 'id')!, deployment: query.version, preview: query.preview === '1' }
}

/** The sandbox gets one port to its pinned deployment. No host URL, session or invite. */
export function appHtml(pkg: AppPackage, preview: boolean) {
  const html = pkg.html ?? '<main style="color:#8794a8;font:18px system-ui;padding:2rem">Unot multiplayer · Open the private room from the App toolbar.</main>'
  return `<!doctype html><meta charset="utf-8"><script>
  (() => {
    let queue = new Promise(resolve => {
      const receive = e => {
        if (e.source !== parent || e.data?.type !== 'zugoid-app-connect' || !e.ports[0]) return
        removeEventListener('message', receive)
        resolve(e.ports[0])
      }
      addEventListener('message', receive)
    })
    let n = 0
    function call(input) {
      const port = queue
      const result = port.then(p => new Promise((resolve, reject) => {
        const id = String(++n)
        p.onmessage = ({data}) => {
          if (data.id !== id) return
          data.error ? reject(new Error(data.error)) : resolve(data.result)
        }
        p.postMessage({id,input})
      }))
      queue = result.then(() => port, () => port)
      return result
    }
    window.zugoid = Object.freeze({preview:${preview}, call, run:(handler,input={}) => call({handler,input}), read:(source,page=1,pageSize=100) => call({source,page,pageSize})})
  })()
  </script>${html.replace(/^<!doctype html>/i, '')}`
}
