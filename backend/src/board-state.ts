import { boardReducer } from "../../common/src/board-reducer"
import { Board, BoardCursorPositions, BoardHistoryEntry, Connection, Id, Item } from "../../common/src/domain"
import { sleep } from "../../common/src/sleep"
import { createAccessToken, createBoard, fetchBoard, MAX_BUNDLE_SIZE, storeEventHistoryBundle } from "./board-store"
import { quickCompactBoardHistory } from "./compact-history"
import { Locks } from "./locker"
import { UserSession, broadcastItemLocks, getBoardSessionCount, getSessionCount } from "./websocket-sessions"
import * as Y from "yjs"
import { inTransaction } from "./db"

// A mutable state object for server side state
export type ServerSideBoardState = {
    ready: true
    board: Board
    recentEvents: BoardHistoryEntry[]
    unsavedSize: number
    recentCrdtUpdate: Uint8Array | null
    currentlyStoring: {
        events: BoardHistoryEntry[]
        crdtUpdate: Uint8Array | null
    } | null
    locks: ReturnType<typeof Locks>
    cursorsMoved: boolean
    cursorPositions: BoardCursorPositions
    accessTokens: string[]
    sessions: UserSession[]
}

export type ServerSideBoardStateInternal =
    | ServerSideBoardState
    | {
          ready: false
          fetch: Promise<ServerSideBoardState | null>
      }

let boards: Map<Id, ServerSideBoardStateInternal> = new Map()

export async function getBoard(id: Id): Promise<ServerSideBoardState | null> {
    let state = boards.get(id)
    if (!state) {
        console.log(`Loading board ${id} into memory`)
        const fetchState = async () => {
            const boardData = await fetchBoard(id)
            if (!boardData) return null
            const { board, accessTokens } = boardData
            return {
                ready: true,
                board,
                accessTokens,
                recentEvents: [],
                unsavedSize: 0,
                recentCrdtUpdate: null,
                currentlyStoring: null,
                locks: Locks((changedLocks) => broadcastItemLocks(id, changedLocks)),
                cursorsMoved: false,
                cursorPositions: {},
                sessions: [],
            } as ServerSideBoardState
        }
        const fetch = fetchState()
        const temporaryState = {
            ready: false as const,
            fetch,
        }
        boards.set(id, temporaryState)
        try {
            const finalState = await fetch
            if (!finalState) {
                boards.delete(id)
                return null
            } else {
                boards.set(id, finalState)
                console.log(`Board loaded into memory: ${id}`)
                return finalState
            }
        } catch (e) {
            boards.delete(id)
            // TODO: avoid retry loop
            console.error(`Board load failed for board ${id}`)
            throw e
        }
    } else if (!state.ready) {
        return await state.fetch
    } else {
        return state
    }
}

export function maybeGetBoard(id: Id): ServerSideBoardState | undefined {
    const state = boards.get(id)
    if (state?.ready) return state
}

export function updateBoards(boardState: ServerSideBoardState, appEvent: BoardHistoryEntry) {
    const currentSerial = boardState.board.serial
    const serial = currentSerial + 1
    if (appEvent.serial !== undefined) {
        throw Error("Event already has serial")
    }
    const { event, size } = toStoredForm(appEvent)
    const eventWithSerial = { ...event, serial }
    if (boardState.unsavedSize + size > MAX_BUNDLE_SIZE) {
        throw Error("Too many changes at once")
    }

    // Not in place: if the event is rejected halfway, the board must stay as it was
    const started = performance.now()
    const updatedBoard = boardReducer(boardState.board, eventWithSerial, { strictOnSerials: true })[0]
    if (performance.now() - started > MAX_EVENT_MS) {
        throw Error("Event is too slow to apply")
    }
    assertNotFull(updatedBoard, boardState.board)

    boardState.board = updatedBoard
    boardState.recentEvents.push(eventWithSerial)
    boardState.unsavedSize += size
    return serial
}

// The time to apply an event can grow with items in event * items on board, and all other boards wait meanwhile. An
// accepted event is applied again on each load of the board, until the next snapshot.
const MAX_EVENT_SIZE = 2000
const MAX_EVENT_MS = 1000
const MAX_BOARD_ITEMS = 10000
const MAX_BOARD_SIZE = 30_000_000
const VALUE_SIZE = 100

// Items are never modified in place, so each has to be measured only once
const itemSizes = new WeakMap<Item | Connection, number>()

function assertNotFull(board: Board, previous?: Board) {
    const measure = (board: Board) => {
        const items = [...Object.values(board.items), ...board.connections]
        let size = 0
        for (const item of items) {
            const itemSize = itemSizes.get(item) ?? toStoredJson(item).size
            itemSizes.set(item, itemSize)
            size += itemSize
        }
        return { count: items.length, size }
    }
    const { count, size } = measure(board)
    if (count <= MAX_BOARD_ITEMS && size <= MAX_BOARD_SIZE) return
    // Making a board that is already too large smaller is fine
    const before = previous ? measure(previous) : { count: 0, size: 0 }
    if (count > Math.max(before.count, MAX_BOARD_ITEMS) || size > Math.max(before.size, MAX_BOARD_SIZE)) {
        throw Error("Board is full")
    }
}

/**
 * Returns the event as it will be when loaded back from the database, or throws if it can't be saved. Applying anything
 * else could leave a board that stops saving, or that can't be loaded again.
 */
function toStoredForm(event: BoardHistoryEntry): { event: BoardHistoryEntry; size: number } {
    if (event.action === "item.bootstrap" || event.firstSerial !== undefined) {
        throw Error("Event is not allowed from clients")
    }
    if (event.action === "board.rename" && typeof event.name !== "string") {
        throw Error("Board name must be text")
    }
    if (Object.values(event).some((value) => Array.isArray(value) && value.length > MAX_EVENT_SIZE)) {
        throw Error("Event has too many items")
    }
    const { json, size } = toStoredJson(event)
    return { event: JSON.parse(json), size }
}

/** Also returns the size in memory, roughly. Many small values need far more than one text of the same length. */
function toStoredJson(value: unknown): { json: string; size: number } {
    const assertText = (text: string) => {
        // PostgreSQL rejects these in JSON
        if (text.includes("\0") || /\p{Surrogate}/u.test(text)) throw Error("Event contains invalid text")
    }
    let values = 0
    const json = JSON.stringify(value, (key, value) => {
        values++
        assertText(key)
        if (typeof value === "string") assertText(value)
        return value
    })
    return { json, size: json.length + values * VALUE_SIZE }
}

export function updateBoardCrdt(id: Id, crdtUpdate: Uint8Array) {
    const boardState = maybeGetBoard(id)

    if (!boardState) {
        console.warn("CRDT update for board not loaded into memory", id)
    } else {
        boardState.recentCrdtUpdate = combineCrdtUpdates(boardState.recentCrdtUpdate, crdtUpdate)
    }
}

export async function addBoard(board: Board, createToken?: boolean): Promise<ServerSideBoardState> {
    if (toStoredJson({ ...board, items: null, connections: null }).size > MAX_BUNDLE_SIZE) throw Error("Board is full")
    assertNotFull(board)
    board = await createBoard(board)
    const accessTokens = createToken ? [await createAccessToken(board)] : []
    const boardState = {
        ready: true as const,
        board,
        serial: 0,
        recentEvents: [],
        unsavedSize: 0,
        recentCrdtUpdate: null,
        currentlyStoring: null,
        locks: Locks((changedLocks) => broadcastItemLocks(board.id, changedLocks)),
        cursorsMoved: false,
        cursorPositions: {},
        accessTokens,
        sessions: [],
    }
    boards.set(board.id, boardState)
    return boardState
}

export function getActiveBoards() {
    return [...boards.values()].filter((b) => b.ready) as ServerSideBoardState[]
}

let savingPromise: Promise<void> = saveBoards()

async function saveBoards() {
    await sleep(1000)
    for (let state of boards.values()) {
        if (state.ready) await saveBoardChanges(state)
    }
    savingPromise = saveBoards()
}

export async function awaitSavingChanges() {
    await savingPromise
}

async function saveBoardChanges(state: ServerSideBoardState) {
    if (state.recentEvents.length > 0 || state.recentCrdtUpdate !== null) {
        if (state.currentlyStoring) {
            throw Error("Invariant failed: storingEvents not empty")
        }
        const events = state.recentEvents.splice(0)
        const size = state.unsavedSize
        const crdtUpdate = state.recentCrdtUpdate
        state.currentlyStoring = {
            events,
            crdtUpdate,
        }
        state.recentCrdtUpdate = null
        console.log(
            `Saving board ${state.board.id} at serial ${state.board.serial} with ${
                state.currentlyStoring.events.length
            } new events ${crdtUpdate ? "and CRDT update of size " + crdtUpdate.length : ""}`,
        )
        const lastSerial = state.board.serial
        try {
            await inTransaction((client) =>
                storeEventHistoryBundle(state.board.id, events, lastSerial, crdtUpdate, client),
            )
            state.unsavedSize -= size
        } catch (e) {
            // Push event back to the head of save list for retrying later
            state.recentEvents = [...state.currentlyStoring.events, ...state.recentEvents]
            state.recentCrdtUpdate = combineCrdtUpdates(state.currentlyStoring.crdtUpdate, state.recentCrdtUpdate)
            console.error("Board save failed for board", state.board.id, e)
        }
        state.currentlyStoring = null
    }
    if (state.recentEvents.length === 0 && getBoardSessionCount(state.board.id) === 0) {
        console.log(`Purging board ${state.board.id} from memory`)
        boards.delete(state.board.id)
        await quickCompactBoardHistory(state.board.id)
    }
}

export function combineCrdtUpdates(a: Uint8Array | null, b: Uint8Array | null) {
    if (!a) return b
    if (!b) return a
    return Y.mergeUpdates([a, b])
}

export function getActiveBoardCount() {
    return boards.size
}

setInterval(() => {
    console.log("Statistics: active boards " + getActiveBoardCount() + ", sessions " + getSessionCount())
}, 60000)
