import { parentPort, workerData } from "worker_threads"
import * as Y from "yjs"

// Runs in a worker thread, see assertLoadable
Y.applyUpdate(new Y.Doc(), workerData)
parentPort?.postMessage("loaded")
