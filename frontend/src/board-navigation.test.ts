import * as L from "lonna"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { EventFromServer, UIEvent } from "../../common/src/domain"

vi.mock("harmaja-router", () => ({}))
import { createBoardAndNavigate } from "./board-navigation"

beforeEach(() => {
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

function setup(answers: (string | null)[], storage: Record<string, string> = {}) {
    const prompt = vi.fn(() => answers.shift() ?? null)
    vi.stubGlobal("localStorage", storage)
    vi.stubGlobal("window", { prompt })
    const server = L.bus<EventFromServer>()
    const opened: string[] = []
    const passwords: unknown[] = []
    const dispatch = (e: UIEvent) => {
        if (e.action !== "board.add") return
        passwords.push(e.password)
        const boardId = e.payload.id
        server.push(
            e.password === "right" ? { action: "board.add.ack", boardId } : { action: "board.add.denied", boardId },
        )
    }
    const navigator = {
        navigateByParams: (_: string, { boardId }: { boardId: string }) => opened.push(boardId),
    } as unknown as Parameters<typeof createBoardAndNavigate>[2]
    const create = (id: string) => {
        createBoardAndNavigate({ id, name: id }, dispatch, navigator, server)
        vi.runAllTimers()
    }
    return { create, opened, passwords, prompt, storage }
}

it("asks for the password until it is right, and remembers it", () => {
    const { create, opened, passwords, prompt, storage } = setup(["wrong", " right "])
    create("a")
    expect(passwords).toEqual([undefined, "wrong", "right"])
    expect(opened).toEqual(["a"])
    expect(storage).toEqual({ boardCreationPassword: "right" })
    create("b")
    expect(prompt).toHaveBeenCalledTimes(2)
    expect(opened).toEqual(["a", "b"])
})

it("creates nothing when the question is cancelled, and opens only the new board next time", () => {
    const { create, opened, storage } = setup([null, "right"])
    create("a")
    expect(opened).toEqual([])
    expect(storage).toEqual({})
    create("b")
    expect(opened).toEqual(["b"])
})
