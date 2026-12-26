import { range, shuffle } from "lodash"
import { expect, it } from "vitest"
import * as Y from "yjs"
import { assertLoadable, mergeCrdtUpdates } from "./crdt-updates"

it("merges any number of updates into one with the same text", async () => {
    const doc = new Y.Doc()
    const updates: Uint8Array[] = []
    doc.on("update", (update) => updates.push(update))
    for (const i of range(1234)) doc.getText("text").insert(Math.floor((i * 7) % (i + 1)), String(i % 10))
    doc.getText("text").delete(100, 200)

    const merged = new Y.Doc()
    const update = await mergeCrdtUpdates(shuffle(updates))
    if (!update) throw Error("No update")
    Y.applyUpdate(merged, update)
    expect(merged.getText("text").toString()).toBe(doc.getText("text").toString())
    expect(merged.getText("text")).toHaveLength(1034)
})

it("returns nothing when there is nothing to merge", async () => {
    expect(await mergeCrdtUpdates([])).toBeNull()
})

it("refuses an update that takes too long to load", async () => {
    const doc = new Y.Doc()
    for (const i of range(20_000)) doc.getText("text").insert(Math.floor((i * 7) % (i + 1)), "x")
    const update = Y.encodeStateAsUpdate(doc)
    await assertLoadable(update)
    await expect(assertLoadable(update, 1)).rejects.toThrow("too long")
    await expect(assertLoadable(new Uint8Array(30_000).fill(255))).rejects.toThrow()
})
