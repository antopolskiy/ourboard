import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { getBoardInfo } from "../../backend/src/board-store"
import { closeConnectionPool, initDB } from "../../backend/src/db"
import { startExpressServer } from "../../backend/src/express-server"
import { EventFromServer } from "../../common/src/domain"

const PORT = 13391

// Test files run in parallel, and only one at a time can run migrations on a database, so this one uses its own
const { originalURL, database } = vi.hoisted(() => {
    const originalURL = process.env.DATABASE_URL ?? "postgres://r-board:secret@127.0.0.1:13338/r-board"
    const database = "board_creation_test"
    process.env.DATABASE_URL = originalURL.replace(/[^/]*$/, database)
    process.env.SESSION_SIGNING_SECRET ??= "notsosecretthing"
    process.env.BOARD_CREATION_PASSWORD = "correct horse"
    return { originalURL, database }
})

describe("creating boards with a password", () => {
    let stop: () => void

    beforeAll(async () => {
        const client = new Client(originalURL)
        await client.connect()
        await client.query(`DROP DATABASE IF EXISTS ${database}`)
        await client.query(`CREATE DATABASE ${database}`)
        await client.end()
        await initDB("./backend")
        stop = startExpressServer(PORT)
    })

    afterAll(async () => {
        stop()
        await closeConnectionPool()
    })

    function addThroughSocket(path: string, event: object) {
        return new Promise<{ required?: boolean; answer: string }>((resolve, reject) => {
            const socket = new WebSocket(`ws://127.0.0.1:${PORT}${path}`)
            let required: boolean | undefined
            socket.onerror = reject
            socket.onopen = () => socket.send(JSON.stringify({ events: [{ action: "board.add", ...event }] }))
            socket.onmessage = ({ data }) => {
                const e = JSON.parse(data) as EventFromServer
                if (e.action === "server.config") required = e.creationPasswordRequired
                if (e.action === "board.add.ack" || e.action === "board.add.denied") {
                    socket.close()
                    resolve({ required, answer: e.action })
                }
            }
        })
    }

    it.each([undefined, "", "wrong", "correct horse ", null, 1, {}, ["correct horse"]])(
        "refuses the password %j",
        async (password) => {
            for (const path of ["/socket/lobby", "/socket/board/denied"]) {
                const result = await addThroughSocket(path, { payload: { id: "denied", name: "x" }, password })
                expect(result).toEqual({ required: true, answer: "board.add.denied" })
            }
            expect(await getBoardInfo("denied")).toBeNull()
        },
    )

    it("creates a board with the right password", async () => {
        const event = { payload: { id: "allowed", name: "x" }, password: "correct horse" }
        expect(await addThroughSocket("/socket/lobby", event)).toEqual({ required: true, answer: "board.add.ack" })
        expect(await getBoardInfo("allowed")).toMatchObject({ id: "allowed" })
    })

    it("needs the password in the API too", async () => {
        const create = (headers: Record<string, string>) =>
            fetch(`http://127.0.0.1:${PORT}/api/v1/board`, {
                method: "POST",
                headers: { "content-type": "application/json", ...headers },
                body: JSON.stringify({ name: "from API" }),
            })
        expect((await create({})).status).toBe(400)
        expect((await create({ API_TOKEN: "wrong" })).status).toBe(400)
        const created = await create({ API_TOKEN: "correct horse" })
        expect(created.status).toBe(200)
        expect(await getBoardInfo((await created.json()).id)).toMatchObject({ name: "from API" })
    })
})
