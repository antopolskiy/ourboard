import dotenv from "dotenv"
dotenv.config()

import { exampleBoard } from "../../common/src/domain"
import { isCreationPasswordRequired } from "./board-creation"
import { awaitSavingChanges } from "./board-state"
import { createBoard, getBoardInfo } from "./board-store"
import { initDB } from "./db"
import { startExpressServer } from "./express-server"
import { startWatchdog } from "./watchdog"
import { terminateSessions } from "./websocket-sessions"

let stopServer: (() => void) | null = null

async function shutdown() {
    console.log("Shutdown initiated. Closing sockets.")
    if (stopServer) stopServer()
    terminateSessions()
    console.log("Shutdown in progress. Waiting for all changes to be saved...")
    await awaitSavingChanges()
    console.log("Shutdown complete. Exiting process.")
    process.exit(0)
}

process.on("SIGTERM", () => {
    console.log("Received SIGTERM. Initiating shutdown.")
    void shutdown()
})

const PORT = parseInt(process.env.PORT || "1337", 10)
const HTTPS_PORT = process.env.HTTPS_PORT ? parseInt(process.env.HTTPS_PORT, 10) : undefined
const BIND_UWEBSOCKETS_TO_PORT = process.env.BIND_UWEBSOCKETS_TO_PORT === "true"
if (BIND_UWEBSOCKETS_TO_PORT && process.env.UWEBSOCKETS_PORT) {
    throw Error("Cannot have both UWEBSOCKETS_PORT and BIND_UWEBSOCKETS_TO_PORT envs")
}
const HTTP_PORT = BIND_UWEBSOCKETS_TO_PORT ? null : PORT
const UWEBSOCKETS_PORT = BIND_UWEBSOCKETS_TO_PORT
    ? PORT
    : process.env.UWEBSOCKETS_PORT
      ? parseInt(process.env.UWEBSOCKETS_PORT, 10)
      : null

startWatchdog()

initDB()
    .then(async () => {
        // The example board is open to everyone, which defeats limiting who can create boards
        if (!isCreationPasswordRequired() && !(await getBoardInfo("default"))) {
            await createBoard(exampleBoard)
        }
    })
    .then(() => {
        if (HTTP_PORT) {
            stopServer = startExpressServer(HTTP_PORT, HTTPS_PORT)
        }
        if (UWEBSOCKETS_PORT) {
            void import("./uwebsockets-server").then((uwebsockets) => {
                uwebsockets.startUWebSocketsServer(UWEBSOCKETS_PORT)
            })
        }
    })
    .catch((e) => {
        // Without exiting, background timers would keep a server running that never starts listening
        console.error("Startup failed", e)
        process.exit(1)
    })
