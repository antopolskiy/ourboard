import * as L from "lonna"
import { expect, it } from "vitest"
import { UIEvent } from "../../../common/src/domain"
import { GenericServerConnection } from "./server-connection"

it("sends a new board as soon as the connection is open", () => {
    const sent: unknown[] = []
    const socket = Object.assign(new EventTarget(), {
        send: (data: string) => sent.push(JSON.parse(data)),
        close: () => {},
    })
    const connection = GenericServerConnection(L.constant("ws://server"), L.constant(false), () => socket)
    const event: UIEvent = { action: "board.add", payload: { id: "1", name: "new board" } }
    connection.send(event)
    expect(sent).toEqual([])
    socket.dispatchEvent(new Event("open"))
    expect(sent).toEqual([{ events: [event] }])
    connection.send({ ...event, payload: { id: "2", name: "another" } })
    expect(sent).toHaveLength(2)
})
