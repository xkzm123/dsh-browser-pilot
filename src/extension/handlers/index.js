/**
 * The RPC surface, grouped by what the caller is doing.
 *
 * The keys are exactly the names in `METHODS` (lib/protocol.js); the router
 * refuses a method that is not here, so a handler without a protocol entry is
 * unreachable and a protocol entry without a handler fails loudly instead of
 * silently.
 *
 * @module dsh-browser-pilot/extension/handlers
 */

import { actingHandlers } from './acting.js'
import { batchHandlers } from './batch.js'
import { captureHandlers } from './capture.js'
import { debuggerHandlers } from './debugger.js'
import { mediaHandlers } from './media.js'
import { navigationHandlers } from './navigation.js'
import { readingHandlers } from './reading.js'
import { sensitiveHandlers } from './sensitive.js'
import { tabHandlers } from './tabs.js'

/** method name → async (ctx) => result, where ctx is built by ../router.js. */
export const HANDLERS = {
  ...tabHandlers,
  ...navigationHandlers,
  ...readingHandlers,
  ...actingHandlers,
  ...batchHandlers,
  ...sensitiveHandlers,
  ...mediaHandlers,
  ...captureHandlers,
  ...debuggerHandlers,
}
