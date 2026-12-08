/**
 * In-page state that must survive re-injection.
 *
 * `chrome.scripting.executeScript({ files })` runs the content script again on
 * every call. The bundle therefore installs itself at most once (`main.js`) and
 * keeps its ref table and generation counter here, where a second injection
 * cannot reset them.
 *
 * @module dsh-browser-pilot/extension/content/state
 */

/** Snapshot generation counter; a ref is only valid for the generation that made it. */
export let generation = 0

/** ref → Element. In memory only: never mirrored onto the page DOM. */
export const refs = new Map()

/** Start a new generation; refs from earlier snapshots stop resolving to the same node. */
export function nextGeneration() {
  generation += 1
  return generation
}
