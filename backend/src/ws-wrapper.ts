import * as WebSocket from "ws"
import * as uuid from "uuid"
import { EventFromServer } from "../../common/src/domain"

// Counts what all connections have sent and the server hasn't finished handling. Without a limit, a single connection can
// send slow messages faster than they're handled, until the server runs out of memory.
export const MAX_UNHANDLED_LENGTH = 20 * 1024 * 1024
let unhandledLength = 0

export const WsWrapper = (ws: WebSocket) => {
    const onError = (f: () => void) => {
        ws.addEventListener("error", f)
    }
    const onMessage = (f: (msg: object) => void | Promise<void>) => {
        ws.addEventListener("message", async (msg: WebSocket.MessageEvent) => {
            const text = String(msg.data)
            if (unhandledLength + text.length > MAX_UNHANDLED_LENGTH) {
                console.warn("Too many unhandled messages. Closing connection.")
                ws.close()
                return
            }
            unhandledLength += text.length
            try {
                await f(JSON.parse(text))
            } catch (e) {
                console.error("Error in WsWrapper/onMessage. Closing connection.", e)
                ws.close()
            } finally {
                unhandledLength -= text.length
            }
        })
    }
    const onClose = (f: () => void) => {
        ws.addEventListener("close", f)
    }
    return {
        send: (buffer: Buffer) => {
            try {
                ws.send(buffer, { binary: false })
            } catch {
                ws.close()
            }
        },
        onError,
        onMessage,
        onClose,
        id: uuid.v4(),
        close: () => ws.close(),
    }
}
export type WsWrapper = ReturnType<typeof WsWrapper>

type CachedBuffer = { msg: EventFromServer; buffer: Buffer }
let cachedBuffer: CachedBuffer | null = null
export function toBuffer(msg: EventFromServer) {
    // We cache the latest buffer to avoid creating a new buffer for every message.
    if (cachedBuffer && cachedBuffer.msg === msg) {
        return cachedBuffer.buffer
    }
    cachedBuffer = { msg, buffer: Buffer.from(JSON.stringify(msg)) }
    return cachedBuffer.buffer
}
