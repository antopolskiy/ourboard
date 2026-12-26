import { Worker } from "worker_threads"

const LIMIT_SECONDS = 15

// Runs in its own thread, so it still works while the main thread is busy
const code = `
const { parentPort } = require("worker_threads")
let missed = 0
parentPort.on("message", () => { missed = 0 })
setInterval(() => {
    if (++missed > ${LIMIT_SECONDS}) {
        require("fs").writeSync(2, "Main thread blocked for ${LIMIT_SECONDS} seconds. Killing the process.\\n")
        process.kill(process.pid, "SIGKILL")
    }
}, 1000)
`

/**
 * Ends the process if the main thread hangs, so that whatever runs the server can restart it. Some board events take
 * far longer to apply than their size suggests, and without this a single one could block all boards for hours.
 */
export function startWatchdog() {
    const worker = new Worker(code, { eval: true })
    worker.unref()
    setInterval(() => worker.postMessage(null), 1000).unref()
}
