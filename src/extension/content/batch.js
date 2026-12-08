/**
 * In-page `page.batch`: only the page.* methods, only when called from the page.
 *
 * The service worker dispatches the real `page.batch` (it can reach CDP and
 * tabs); this copy exists for callers that already run inside the page and can
 * only see the DOM. It reports `trusted` steps as ignored instead of pretending
 * to honour them.
 *
 * @module dsh-browser-pilot/extension/content/batch
 */

import { MAX_BATCH_STEPS } from './constants.js'
import { fail } from './errors.js'
import { HANDLERS } from './handlers.js'
export async function batch(params) {
  const p = params || {}
  const steps = Array.isArray(p.steps) ? p.steps : []
  if (!steps.length) return fail('BAD_REQUEST', 'batch needs a non-empty steps array', 'Each step is { method, params }.')
  if (steps.length > MAX_BATCH_STEPS)
    return fail('BAD_REQUEST', `batch is limited to ${MAX_BATCH_STEPS} steps`, 'Split the work across several batch calls.')
  const stopOnError = p.stopOnError !== false
  const results = []
  let stopped = false
  let sawTrusted = false
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index] || {}
    const method = typeof step.method === 'string' ? step.method : ''
    const stepParams = step.params && typeof step.params === 'object' ? step.params : {}
    if (stepParams.trusted === true) sawTrusted = true
    const started = Date.now()
    const handler = HANDLERS[method]
    if (!handler) {
      results.push({
        index,
        method,
        ok: false,
        error: fail('BAD_REQUEST', `unknown batch step method: ${method || '(missing)'}`, 'Only page.* methods can run inside a batch.')
          .__error,
        ms: Date.now() - started,
      })
      if (stopOnError) {
        stopped = true
        break
      }
      continue
    }
    let outcome
    try {
      outcome = await handler(stepParams)
    } catch (e) {
      outcome = fail('INTERNAL', String((e && e.message) || e), 'The step threw; retry it alone to see the raw failure.')
    }
    if (outcome && outcome.__error) {
      results.push({ index, method, ok: false, error: outcome.__error, ms: Date.now() - started })
      if (stopOnError) {
        stopped = true
        break
      }
    } else {
      results.push({ index, method, ok: true, result: outcome, ms: Date.now() - started })
    }
  }
  const result = { steps: results, count: results.length, stopped, total: steps.length }
  if (sawTrusted) {
    result.note = 'trusted:true is ignored inside a batch; call page.click/page.type/page.pressKey directly for CDP input'
  }
  return result
}
