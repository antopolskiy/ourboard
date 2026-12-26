import { EventEmitter } from "events"
import * as encoding from "lib0/encoding"
import { expect, it, vi } from "vitest"
import * as WebSocket from "ws"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import { sleep } from "../../../common/src/sleep"
import { messageSync } from "./Protocol"
import YWebSocketServer from "./YWebSocketServer"

function fakeConnection() {
    const sent: Uint8Array[] = []
    const conn = Object.assign(new EventEmitter(), {
        readyState: 1,
        send: (message: Uint8Array) => sent.push(message),
        close: vi.fn(),
    })
    return { conn: conn as unknown as WebSocket & EventEmitter, sent }
}

function edit(text: string) {
    const doc = new Y.Doc()
    doc.getText("text").insert(0, text)
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(doc))
    return encoding.toUint8Array(encoder)
}

it("handles edits that arrive during loading after it, so that they are saved", async () => {
    const saved: Uint8Array[] = []
    const server = new YWebSocketServer({
        persistence: {
            bindState: async (_name, doc) => {
                await sleep(50)
                expect(doc.getText("text").toString()).toBe("")
                doc.on("update", (update: Uint8Array) => saved.push(update))
            },
            writeState: async () => {},
        },
    })
    const { conn, sent } = fakeConnection()
    const connected = server.setupWSConnection(conn, "doc", false)
    conn.emit("message", edit("early").buffer)
    expect(sent).toEqual([])
    await connected
    expect(saved).toHaveLength(1)
    const stored = new Y.Doc()
    Y.applyUpdate(stored, saved[0])
    expect(stored.getText("text").toString()).toBe("early")
    conn.emit("close")
})

it("closes the connection if loading fails", async () => {
    const server = new YWebSocketServer({
        persistence: { bindState: () => Promise.reject(Error("can't load")), writeState: async () => {} },
    })
    const { conn } = fakeConnection()
    const connected = server.setupWSConnection(conn, "doc", false)
    conn.emit("message", edit("early").buffer)
    await expect(connected).rejects.toThrow("can't load")
    expect(conn.close).toHaveBeenCalled()
    conn.emit("close")
})
