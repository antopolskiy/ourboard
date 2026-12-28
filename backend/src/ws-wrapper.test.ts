import { expect, it, vi } from "vitest"
import * as WebSocket from "ws"
import { MAX_UNHANDLED_LENGTH, WsWrapper } from "./ws-wrapper"

function connect(handle: (msg: object) => Promise<void>) {
    let receive: (msg: { data: string }) => void = () => {}
    const close = vi.fn()
    const addEventListener = (_: string, f: typeof receive) => {
        receive = f
    }
    WsWrapper({ addEventListener, close } as unknown as WebSocket).onMessage(handle)
    return { send: (length: number) => receive({ data: JSON.stringify("x".repeat(length - 2)) }), close }
}

it("closes a connection that sends more than the server can keep up with", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const finish: (() => void)[] = []
    const handle = vi.fn(() => new Promise<void>((resolve) => finish.push(resolve)))
    const [first, second] = [connect(handle), connect(handle)]
    first.send(MAX_UNHANDLED_LENGTH / 2)
    second.send(MAX_UNHANDLED_LENGTH / 2)
    expect(handle).toHaveBeenCalledTimes(2)
    expect(second.close).not.toHaveBeenCalled()
    second.send(10)
    expect(handle).toHaveBeenCalledTimes(2)
    expect(second.close).toHaveBeenCalledTimes(1)
    expect(first.close).not.toHaveBeenCalled()

    finish.forEach((f) => {
        f()
    })
    await vi.waitFor(() => {
        first.send(MAX_UNHANDLED_LENGTH)
        expect(handle).toHaveBeenCalledTimes(3)
    })
})
