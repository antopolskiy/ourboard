import { chunk } from "lodash"
import * as Y from "yjs"

/**
 * Merges any number of updates into one. Applying that is much faster than applying them one by one. The time to merge
 * grows with the number of updates times their size, so this works in small groups and lets the server do other work in
 * between.
 */
export async function mergeCrdtUpdates(updates: Uint8Array[]): Promise<Uint8Array | null> {
    while (updates.length > 1) {
        const merged: Uint8Array[] = []
        for (const group of chunk(updates, 10)) {
            merged.push(Y.mergeUpdates(group))
            await new Promise((resolve) => setImmediate(resolve))
        }
        updates = merged
    }
    return updates[0] ?? null
}
