import dotenv from "dotenv"
import express from "express"
import expressWs from "express-ws"
import fs from "fs"
import * as Http from "http"
import * as Https from "https"
import * as path from "path"

import apiRoutes from "./api/api-routes"
import { handleBoardEvent } from "./board-event-handler"
import { BoardYJSServer } from "./board-yjs-server"
import { getConfig } from "./config"
import { connectionHandler } from "./connection-handler"
import { serveExternalAssets } from "./external-assets"
import { getEnv } from "./env"
import { serveLocalAssets } from "./local-assets"
import { authProvider, setupAuth } from "./oauth"

import { possiblyRequireAuth } from "./require-auth"
import { createGetSignedPutUrl } from "./storage"
import { WsWrapper } from "./ws-wrapper"
import Cookies from "cookies"
import { removeAuthenticatedUser, setAuthenticatedUser } from "./http-session"

dotenv.config()

// Boards show content from other people, so scripts may only come from our own files. Images, and the requests
// that import them, may go anywhere, because items can refer to images on any site.
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src * data: blob:",
    "media-src * data: blob:",
    "connect-src * ws: wss: data: blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
].join("; ")

const MAX_WEBSOCKET_MESSAGE_BYTES = 2 * 1024 * 1024

export const startExpressServer = (httpPort?: number, httpsPort?: number): (() => void) => {
    const config = getConfig()

    const app = express()

    if (authProvider) {
        setupAuth(app, authProvider)
    } else {
        app.get("/logout", async (req, res) => {
            removeAuthenticatedUser(req, res)
            res.redirect("/")
        })
    }
    if (process.env.ENABLE_TEST_LOGIN === "true") {
        // Signs in anyone who asks. Only for end-to-end tests.
        app.get("/test-callback", async (req, res) => {
            const cookies = new Cookies(req, res)
            const returnTo = cookies.get("returnTo") || "/"
            setAuthenticatedUser(req, res, { domain: null, email: "ourboardtester@test.com", name: "Ourboard tester" })
            res.redirect(returnTo)
        })
    }

    possiblyRequireAuth(app)

    app.use((_req, res, next) => {
        res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        next()
    })

    app.use("/", express.static("../frontend/dist"))

    if (config.storageBackend.type === "LOCAL") {
        serveLocalAssets(app, config.storageBackend.directory)
    }

    serveExternalAssets(app)

    app.get("/b/:boardId", async (_req, res) => {
        res.sendFile(path.resolve("../frontend/dist/index.html"))
    })

    app.use(apiRoutes.handler())

    let stop = () => {}

    if (httpPort) {
        const http = new Http.Server(app)
        startWs(http, app)
        http.listen(httpPort, () => {
            console.log("Listening HTTP on port " + httpPort)
        })
        const prevStop = stop
        stop = () => {
            prevStop()
            http.close()
        }
    }

    if (httpsPort) {
        let https = new Https.Server(
            {
                cert: fs.readFileSync(getEnv("HTTPS_CERT_FILE")),
                key: fs.readFileSync(getEnv("HTTPS_KEY_FILE")),
            },
            app,
        )
        startWs(https, app)
        https.listen(httpsPort, () => {
            console.log("Listening HTTPS on port " + httpsPort)
        })
        const prevStop = stop
        stop = () => {
            prevStop()
            https.close()
        }
    }

    const redirectURL = process.env.REDIRECT_URL
    if (redirectURL) {
        app.get("*", function (req, res, next) {
            if (req.headers["x-forwarded-proto"] !== "https") {
                res.redirect(redirectURL)
            } else {
                next()
            }
        })
    }
    return stop
}

function startWs(http: Http.Server | Https.Server, app: express.Express) {
    const ws: expressWs.Instance = expressWs(app, http, { wsOptions: { maxPayload: MAX_WEBSOCKET_MESSAGE_BYTES } })
    // An invalid frame emits an error, which would end the process if a socket had no listener for it
    ws.getWss().on("connection", (socket) => socket.on("error", () => socket.close()))

    const signedPutUrl = createGetSignedPutUrl(getConfig().storageBackend)

    ws.app.ws("/socket/lobby", (socket) => {
        connectionHandler(WsWrapper(socket), handleBoardEvent(null, signedPutUrl))
    })
    ws.app.ws("/socket/board/:boardId", (socket, req) => {
        const boardId = req.params.boardId
        connectionHandler(WsWrapper(socket), handleBoardEvent(boardId, signedPutUrl))
    })

    BoardYJSServer(ws, "/socket/yjs/board/:boardId/")

    ws.app.ws("*", (socket, req) => {
        console.warn(`Unexpected WS connection: ${req.url} `)
        socket.close()
    })
}
