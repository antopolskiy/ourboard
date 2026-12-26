import { existsSync } from "fs"
import { chunk } from "lodash"
import path from "path"
import { Worker } from "worker_threads"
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

const ALWAYS_LOADABLE_SIZE = 20_000
const MAX_LOAD_MS = 5000

/**
 * Throws if loading the update takes too long. Some edits that conflict with each other take minutes to load, no matter
 * how small they are, and nothing can interrupt that. So this first tries it in a thread that can be stopped.
 */
export async function assertLoadable(update: Uint8Array, maxMs = MAX_LOAD_MS) {
    if (update.length < ALWAYS_LOADABLE_SIZE) return
    const worker = new Worker(checkFile(), {
        workerData: update,
        resourceLimits: { maxOldGenerationSizeMb: 300 },
    })
    const timeout = setTimeout(() => worker.terminate(), maxMs)
    try {
        await new Promise<void>((resolve, reject) => {
            worker.on("message", () => resolve())
            worker.on("error", reject)
            worker.on("exit", () => reject(Error("Text takes too long to load")))
        })
    } finally {
        clearTimeout(timeout)
    }
}

function checkFile() {
    // In the production bundle, compiled by tsc, and in tests
    const files = ["crdt-check/index.js", "crdt-check.js", "crdt-check.ts"].map((file) => path.resolve(__dirname, file))
    const found = files.find((file) => existsSync(file))
    if (!found) throw Error("crdt-check not found")
    return found
}
