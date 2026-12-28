import { createHmac, timingSafeEqual } from "crypto"
import express, { Express } from "express"
import fs from "fs"
import path from "path"
import { pipeline } from "stream/promises"
import * as uuid from "uuid"
import { getEnv } from "./env"

// The frontend names each asset by the MD5 of its content. Accepting nothing else keeps uploads inside the asset directory.
const ASSET_ID = /^[a-f0-9]{32}$/

const UPLOAD_MUST_START_WITHIN_MILLIS = 5 * 60 * 1000

const sign = (id: string, expires: string) =>
    createHmac("sha256", getEnv("SESSION_SIGNING_SECRET")).update(`upload ${id} ${expires}`).digest()

/** Only given to people on a board, so that nobody else can fill the storage */
export function getSignedLocalPutUrl(id: string): string {
    const expires = String(Date.now() + UPLOAD_MUST_START_WITHIN_MILLIS)
    return `/assets/${id}?expires=${expires}&signature=${sign(id, expires).toString("hex")}`
}

function isSigned(id: string, { expires, signature }: Record<string, unknown>) {
    if (typeof expires !== "string" || typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return false
    return timingSafeEqual(Buffer.from(signature, "hex"), sign(id, expires)) && Date.now() < Number(expires)
}

export function serveLocalAssets(app: Express, directory: string) {
    // Left behind if the server stopped during an upload
    for (const file of fs.readdirSync(directory)) {
        if (file.endsWith(".part")) fs.rmSync(path.join(directory, file), { force: true })
    }

    app.put("/assets/:id", async (req, res) => {
        const { id } = req.params
        if (!ASSET_ID.test(id)) {
            return res.sendStatus(400)
        }
        if (!isSigned(id, req.query)) {
            return res.sendStatus(403)
        }
        const target = path.join(directory, id)
        const partial = `${target}.${uuid.v4()}.part`
        try {
            if (fs.existsSync(target)) {
                req.resume()
                return res.sendStatus(200)
            }
            // Renaming a finished file into place means an interrupted upload never leaves a broken asset behind
            await pipeline(req, fs.createWriteStream(partial, { flags: "wx" }))
            await fs.promises.rename(partial, target)
            res.sendStatus(200)
        } catch (e) {
            console.error(`Storing asset ${id} failed`, e)
            await fs.promises.rm(partial, { force: true }).catch(() => {})
            if (!res.headersSent) res.sendStatus(500)
        }
    })

    app.use(
        "/assets",
        (_req, res, next) => {
            // Uploads are untrusted. The sandbox stops an uploaded HTML or SVG file from running scripts in our origin.
            res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'")
            next()
        },
        express.static(directory),
    )
}
