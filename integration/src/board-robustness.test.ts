import _ from "lodash"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
    addBoard,
    awaitSavingChanges,
    getActiveBoardCount,
    getBoard,
    ServerSideBoardState,
    updateBoards,
} from "../../backend/src/board-state"
import { assertNotNull } from "../../common/src/assertNotNull"
import {
    createBoard,
    fetchBoard,
    getBoardHistoryCrdtUpdates,
    storeEventHistoryBundle,
} from "../../backend/src/board-store"
import { quickCompactBoardHistory } from "../../backend/src/compact-history"
import { closeConnectionPool, initDB, inTransaction, withDBClient } from "../../backend/src/db"
import {
    BoardHistoryEntry,
    Connection,
    Item,
    newBoard,
    newContainer,
    newISOTimeStamp,
    newNote,
    PersistableBoardItemEvent,
} from "../../common/src/domain"

// Test files run in parallel, and only one at a time can run migrations on a database, so this one uses its own
const { originalURL, database } = vi.hoisted(() => {
    const originalURL = process.env.DATABASE_URL ?? "postgres://r-board:secret@127.0.0.1:13338/r-board"
    const database = "board_robustness_test"
    process.env.DATABASE_URL = originalURL.replace(/[^/]*$/, database)
    process.env.SESSION_SIGNING_SECRET ??= "notsosecretthing"
    return { originalURL, database }
})

describe("board robustness", () => {
    beforeAll(async () => {
        const client = new Client(originalURL)
        await client.connect()
        await client.query(`DROP DATABASE IF EXISTS ${database}`)
        await client.query(`CREATE DATABASE ${database}`)
        await client.end()
        await initDB("./backend")
    })

    it("loads more boards at once than there are database connections", async () => {
        const boards = _.range(20).map((i) => newBoard(`board ${i}`))
        for (const board of boards) await createBoard(board)
        const loaded = await Promise.all(boards.map((board) => getBoard(board.id)))
        expect(loaded.map((state) => state?.board.name)).toEqual(boards.map((board) => board.name))
    })

    it.each([50, 150, 300])("rebuilds a board with a gap in its history of %i rows", async (rows) => {
        const board = newBoard("gap")
        await createBoard(board)
        const notes = _.range(rows).map((i) => newNote(`note ${i}`))
        const events = notes.map((note) => addItem(board.id, note))
        await storeEvents(board.id, events, (i) => (i < 20 ? i + 1 : i + 2))
        expect(Object.keys((await fetchBoard(board.id))?.board.items ?? {})).toHaveLength(rows)
    })

    it("keeps database connections usable when a board can't be loaded", async () => {
        const board = newBoard("broken")
        await createBoard(board)
        const broken = { ...addItem(board.id), connections: [connect("missing", "missing")] }
        await storeEvents(board.id, [broken, ..._.range(150).map(() => addItem(board.id))])
        // More times than there are connections
        for (const _i of _.range(12)) await expect(fetchBoard(board.id)).rejects.toThrow("nonexisting item")
        const { id } = (await addBoard(newBoard("intact"))).board
        expect((await fetchBoard(id))?.board.name).toBe("intact")
    })

    it("gives way to other work during a slow load and saves a snapshot after it", async () => {
        const board = newBoard("slow")
        await createBoard(board)
        await inTransaction((client) => {
            const events = _.range(50).map((i) => ({ ...entry(addItem(board.id, newNote("x"))), serial: i + 1 }))
            return storeEventHistoryBundle(board.id, events, 50, null, client)
        })
        let turn = 0
        let immediate = setImmediate(function next() {
            turn++
            immediate = setImmediate(next)
        })
        // Each look at the clock finds that much time has passed
        const turns = new Set<number>()
        let now = Date.now()
        vi.spyOn(Date, "now").mockImplementation(() => {
            turns.add(turn)
            now += 200
            return now
        })
        vi.spyOn(Date.prototype, "getTime").mockImplementation(() => {
            now += 3000
            return now
        })
        try {
            await fetchBoard(board.id)
        } finally {
            clearImmediate(immediate)
            vi.restoreAllMocks()
        }
        expect(turns.size).toBeGreaterThanOrEqual(50)
        const { rows } = await withDBClient((c) => c.query("SELECT content FROM board WHERE id=$1", [board.id]))
        expect(rows[0].content.serial).toBe(50)
        expect(Object.keys(rows[0].content.items)).toHaveLength(50)
    })

    it("leaves the board as it was when an event is rejected halfway", async () => {
        const state = await addBoard(newBoard("rejected"))
        const note = newNote("existing")
        update(state, addItem(state.board.id, note))
        const before = structuredClone(state.board)
        const event = { ...addItem(state.board.id, newNote("new")), connections: [connect(note.id, "missing")] }
        expect(() => update(state, event)).toThrow("nonexisting item")
        expect(state.board).toEqual(before)
        expect(state.recentEvents).toHaveLength(1)
    })

    it("refuses an event that takes too long to apply", async () => {
        const state = await addBoard(newBoard("slow event"))
        const event = addItem(state.board.id, newNote("slow"))
        const applyIn = (ms: number) => {
            vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(ms)
            try {
                update(state, event)
            } finally {
                vi.restoreAllMocks()
            }
        }
        expect(() => applyIn(1001)).toThrow("too slow")
        expect(state.board).toMatchObject({ serial: 0, items: {} })
        expect(state.recentEvents).toEqual([])
        applyIn(1000)
        expect(state.board.serial).toBe(1)
    })

    it("loads a board just as it was after its last event", async () => {
        const state = await addBoard(newBoard("area"))
        const boardId = state.board.id
        const area = newContainer(undefined, 20, 20, 30, 20)
        const note = { ...newNote("right side of the area", undefined, 40, 30), containerId: area.id }
        update(state, addItem(boardId, area, note))
        update(state, { action: "item.update", boardId, items: [{ id: area.id, width: 10 }] })
        update(state, { action: "item.delete", boardId, itemIds: [area.id], connectionIds: [] })
        update(state, { action: "connection.add", boardId, connections: [connect(note.id, { x: 1, y: 1 })] })
        expect(Object.keys(state.board.items)).toEqual([note.id])
        await vi.waitFor(async () => expect((await fetchBoard(boardId))?.board).toEqual(state.board), 5000)
    }, 10000)

    it("loads a board just as it was after a snapshot, also where areas overlap", async () => {
        const board = newBoard("overlap")
        const boardId = board.id
        await createBoard(board)
        // The database sorts the items in a snapshot by id, the other way around than they were added
        const [first, second] = ["b", "a"].map((id, i) => ({ ...newContainer(undefined, i * 2, i * 2, 10, 10), id }))
        const note = { ...newNote("in both", undefined, 5, 5), id: "c", width: 1, height: 1, containerId: first.id }
        const move = { action: "item.move" as const, boardId, items: [{ ...note }], connections: [] }
        await storeEvents(boardId, [addItem(boardId, first, second, note), ..._.range(1000).map(() => move)])

        const loaded = assertNotNull(await fetchBoard(boardId)).board
        const stored = assertNotNull(await fetchBoard(boardId)).board
        expect(stored.items).toEqual(loaded.items)
        expect(Object.keys(stored.items)).toEqual(Object.keys(loaded.items))
    })

    it("limits the size of events and boards", async () => {
        const notes = (count: number) => _.range(count).map(() => newNote("x"))
        const byId = (items: Item[]) => Object.fromEntries(items.map((item) => [item.id, item]))
        const state = await addBoard({ ...newBoard("large"), items: byId(notes(10000)) })
        const { id } = state.board
        expect(() => update(state, addItem(id, ...notes(2001)))).toThrow("too many items")
        expect(() => update(state, addItem(id, newNote("one more")))).toThrow("full")
        expect(Object.keys(state.board.items)).toHaveLength(10000)

        await expect(addBoard({ ...newBoard("too large"), items: byId(notes(10001)) })).rejects.toThrow("full")

        // Also by size, not only by number
        const large = byId(_.range(11).map(() => newNote("x".repeat(3_000_000))))
        await expect(addBoard({ ...newBoard("too large"), items: large })).rejects.toThrow("full")
    })

    it("limits how much one board can add to its history at once", async () => {
        const state = await addBoard(newBoard("busy"))
        const { id } = state.board
        const text = "x".repeat(3_000_000)
        for (const _i of _.range(6)) update(state, addItem(id, newNote(text)))
        expect(() => update(state, addItem(id, newNote(text)))).toThrow("Too many changes")
        await vi.waitFor(() => expect(state.unsavedSize).toBe(0), 5000)
        update(state, addItem(id, newNote(text)))
        expect(state.board.serial).toBe(7)
        // The database needs hundreds of megabytes for these 600 kB
        const many = { ...newNote("x"), values: _.range(200_000).map(() => []) }
        expect(() => update(state, addItem(id, many))).toThrow("Too many changes")
    }, 10000)

    it("leaves large history as it is when compacting", async () => {
        const board = newBoard("large history")
        await createBoard(board)
        const text = "x".repeat(3_000_000)
        const savedAt = new Date()
        for (const serial of _.range(1, 8)) {
            const event = { ...entry(addItem(board.id, newNote(text))), serial }
            await inTransaction((c) => storeEventHistoryBundle(board.id, [event], serial, null, c, savedAt))
        }
        expect(await quickCompactBoardHistory(board.id)).toBe(0)
        expect(Object.keys((await fetchBoard(board.id))?.board.items ?? {})).toHaveLength(7)
    }, 10000)

    it("keeps a continuous history for a board created with items", async () => {
        const note = newNote("from a template")
        const state = await addBoard({ ...newBoard("copy"), items: { [note.id]: note } })
        const { id } = state.board
        update(state, addItem(id, newNote("added")))
        await saved()
        const logged = vi.spyOn(console, "error")
        expect((await fetchBoard(id))?.board).toMatchObject({ serial: 2, items: state.board.items })
        expect(logged).not.toHaveBeenCalled()
        logged.mockRestore()
        const { rows } = await withDBClient((c) =>
            c.query("SELECT first_serial, last_serial FROM board_event WHERE board_id=$1", [id]),
        )
        expect(rows).toEqual([{ first_serial: 1, last_serial: 2 }])
    }, 10000)

    it("refuses to load more collaborative text than the server can handle", async () => {
        const board = newBoard("text")
        await createBoard(board)
        const store = (size: number) =>
            inTransaction((c) => storeEventHistoryBundle(board.id, [], 0, new Uint8Array(size), c))
        const load = () => withDBClient((client) => getBoardHistoryCrdtUpdates(client, board.id))
        for (const size of [4_000_000, 6_000_000]) await store(size)
        expect(await load()).toHaveLength(2)
        await store(1)
        await expect(load()).rejects.toThrow("Too much collaborative text")
    })

    it("refuses events that can't be saved and still saves later ones", async () => {
        const state = await addBoard(newBoard("unsaveable"))
        const { id } = state.board
        const refused = [
            { ...addItem(id, newNote("folded")), firstSerial: 1 },
            { action: "item.bootstrap", boardId: id, items: {}, connections: [] },
            addItem(id, newNote("NUL \0")),
            addItem(id, newNote("lone surrogate \ud83d")),
            addItem(id, { ...newNote("bad key"), "\0": 1 } as Item),
            { action: "board.rename", boardId: id, name: "\udc00" },
            { action: "board.rename", boardId: id, name: null as unknown as string },
        ] as PersistableBoardItemEvent[]
        for (const event of refused) {
            expect(() => update(state, event)).toThrow(/not allowed|invalid text|must be text/)
        }
        // A client can send 1e999, which is read as Infinity and stored as null
        expect(() => update(state, addItem(id, Infinity as unknown as Item))).toThrow()
        const note = newNote("Hyvää, привет 😀")
        update(state, addItem(id, note))
        await vi.waitFor(async () => expect((await fetchBoard(id))?.board.items).toEqual({ [note.id]: note }), 5000)
    }, 10000)

    it("survives losing database connections in use", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {})
        // More times than there are connections, so each one must be given back
        for (const _i of _.range(12)) {
            const lost = withDBClient((client) => client.query("SELECT pg_terminate_backend(pg_backend_pid())"))
            await expect(lost).rejects.toThrow()
        }
        logged.mockRestore()
        expect((await withDBClient((client) => client.query("SELECT 1 AS one"))).rows).toEqual([{ one: 1 }])
    })

    it("survives losing idle database connections", async () => {
        await saved()
        const board = newBoard("still here")
        await createBoard(board)
        const logged = vi.spyOn(console, "error").mockImplementation(() => {})
        const client = new Client(originalURL)
        await client.connect()
        await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1", [database])
        await client.end()
        // Without a listener in the pool, this would be an uncaught exception instead
        await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("Database connection lost", expect.anything()))
        logged.mockRestore()
        expect((await fetchBoard(board.id))?.board.name).toBe("still here")
    }, 10000)

    afterAll(async () => {
        await saved()
        closeConnectionPool()
    })
})

// Resolves when the background saving has nothing left to do
async function saved() {
    await vi.waitFor(() => expect(getActiveBoardCount()).toBe(0), 5000)
    await awaitSavingChanges()
}

async function storeEvents(boardId: string, events: PersistableBoardItemEvent[], serialOf = (i: number) => i + 1) {
    await inTransaction(async (client) => {
        for (const [i, event] of events.entries()) {
            const serial = serialOf(i)
            await storeEventHistoryBundle(boardId, [{ ...entry(event), serial }], serial, null, client)
        }
    })
}

const addItem = (boardId: string, ...items: Item[]) => ({
    action: "item.add" as const,
    boardId,
    items,
    connections: [] as Connection[],
})

const connect = (from: Connection["from"], to: Connection["to"]): Connection => ({
    id: "connection",
    from,
    to,
    controlPoints: [],
    locked: false,
    fromStyle: "none",
    toStyle: "arrow",
    pointStyle: "none",
    action: "connect",
})

const entry = (event: PersistableBoardItemEvent): BoardHistoryEntry => ({
    ...event,
    user: { userType: "unidentified", nickname: "user1" },
    timestamp: newISOTimeStamp(),
})

const update = (state: ServerSideBoardState, event: PersistableBoardItemEvent) => updateBoards(state, entry(event))
