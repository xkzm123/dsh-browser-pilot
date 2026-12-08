/**
 * The `page.batch` handler: many RPC steps under one budget.
 *
 * Steps run in the worker, so a batch may mix page methods with `page.upload`,
 * `page.cookies`, `page.runJs` and tab operations — none of which are reachable
 * from the ISOLATED world. Nested batches are refused, and the router supplies
 * `ctx.runStep`/`ctx.hasHandler` so this module does not import the router.
 *
 * @module dsh-browser-pilot/extension/handlers/batch
 */

import { DEFAULT_REQUEST_TIMEOUT_MS } from '../protocol.js'
import { normalizeError } from '../router.js'
import { bridgeError, clamp } from '../util.js'
export const batchHandlers = {
  'page.batch': async (ctx) => {
    // A batch runs in the service worker, not in the page: a step may be any RPC
    // method (page.upload, page.cookies, page.runJs, tabs.goBack, debugger.*),
    // and none of those are reachable from the ISOLATED world.
    const steps = Array.isArray(ctx.params.steps) ? ctx.params.steps : []
    if (!steps.length) {
      throw bridgeError('BAD_REQUEST', 'page.batch needs a non-empty steps array', 'Each step is { method, params }.')
    }
    const stopOnError = ctx.params.stopOnError !== false
    const budgetMs =
      Number.isFinite(ctx.frame.timeoutMs) && ctx.frame.timeoutMs > 0
        ? clamp(ctx.frame.timeoutMs, 1, 600_000, DEFAULT_REQUEST_TIMEOUT_MS)
        : DEFAULT_REQUEST_TIMEOUT_MS
    const deadline = Date.now() + budgetMs

    const results = []
    let stopped = false
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index] && typeof steps[index] === 'object' ? steps[index] : {}
      const method = typeof step.method === 'string' ? step.method : ''
      const stepParams = step.params && typeof step.params === 'object' && !Array.isArray(step.params) ? step.params : {}
      const startedAt = Date.now()
      const remaining = deadline - startedAt

      if (remaining <= 0) {
        results.push({
          n: index,
          method,
          ok: false,
          ms: 0,
          error: bridgeError(
            'TIMEOUT',
            'the batch budget ran out before this step',
            'Raise timeoutMs, or split the batch into several calls.',
          ),
        })
        stopped = true
        break
      }

      if (!ctx.hasHandler(method) || method === 'page.batch') {
        const reason = method === 'page.batch' ? 'page.batch cannot be nested' : `unknown batch step method: ${method || '(missing)'}`
        results.push({
          n: index,
          method,
          ok: false,
          ms: Date.now() - startedAt,
          error: bridgeError('BAD_REQUEST', reason, 'METHODS in lib/protocol.js lists the complete set; flatten nested batches.'),
        })
        if (stopOnError) {
          stopped = true
          break
        }
        continue
      }

      // Each step gets its own timeoutMs when it has one, never more than what is
      // left of the batch budget.
      const stepBudget =
        Number.isFinite(step.timeoutMs) && step.timeoutMs > 0
          ? Math.min(remaining, clamp(step.timeoutMs, 1, 600_000, remaining))
          : remaining

      try {
        const result = await ctx.runStep(method, stepParams, stepBudget)
        results.push({ n: index, method, ok: true, ms: Date.now() - startedAt, result: result === undefined ? null : result })
      } catch (e) {
        results.push({ n: index, method, ok: false, ms: Date.now() - startedAt, error: normalizeError(e, method) })
        if (stopOnError) {
          stopped = true
          break
        }
      }
    }

    return { steps: results, count: results.length, stopped, total: steps.length }
  },
}
