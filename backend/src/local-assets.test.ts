import express from "express"
import fs from "fs"
import http from "http"
import { AddressInfo } from "net"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { serveLocalAssets } from "./local-assets"

const id = "0123456789abcdef0123456789abcdef"

describe("local assets", () => {
    let root: string
    let directory: string
    let server: http.Server
    let baseURL: string

    beforeEach(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "ourboard-assets-"))
        directory = path.join(root, "localfiles")
        fs.mkdirSync(directory)
        const app = express()
        serveLocalAssets(app, directory)
        server = app.listen(0, "127.0.0.1")
        await new Promise((resolve) => server.once("listening", resolve))
        baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })

    afterEach(async () => {
        vi.restoreAllMocks()
        server.closeAllConnections()
        await new Promise((resolve) => server.close(resolve))
        fs.rmSync(root, { recursive: true })
    })

    const put = (name: string, body: string) => fetch(`${baseURL}/assets/${name}`, { method: "PUT", body })

    it("serves an uploaded asset in a sandbox", async () => {
        expect((await put(id, "content")).status).toBe(200)
        const response = await fetch(`${baseURL}/assets/${id}`)
        expect(response.status).toBe(200)
        expect(await response.text()).toBe("content")
        expect(response.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'")
        expect(fs.readdirSync(directory)).toEqual([id])
    })

    it.each([
        ["path traversal", "..%2Fescaped"],
        ["path traversal to an MD5 name", `..%2F${id}`],
        ["encoded dots", "%2e%2e%2fescaped"],
        ["a file name", "image.png"],
        ["upper case", id.toUpperCase()],
        ["a longer id", `${id}0`],
        ["a trailing newline", `${id}%0A`],
    ])("rejects %s", async (_description, name) => {
        expect((await put(name, "content")).status).toBe(400)
        expect(fs.readdirSync(root)).toEqual(["localfiles"])
        expect(fs.readdirSync(directory)).toEqual([])
    })

    it("leaves no file behind when an upload is aborted", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => {})
        const upload = http.request(`${baseURL}/assets/${id}`, { method: "PUT", headers: { "Content-Length": 1000 } })
        upload.on("error", () => {})
        upload.write("partial")
        await vi.waitFor(() => expect(fs.readdirSync(directory)).toEqual([expect.stringMatching(/\.part$/)]))
        upload.destroy()
        await vi.waitFor(() => expect(logged).toHaveBeenCalled())
        await vi.waitFor(() => expect(fs.readdirSync(directory)).toEqual([]))
        expect((await fetch(`${baseURL}/assets/${id}`)).status).toBe(404)
    })

    it("keeps the first upload of an id", async () => {
        await put(id, "first")
        expect((await put(id, "second")).status).toBe(200)
        expect(await (await fetch(`${baseURL}/assets/${id}`)).text()).toBe("first")
        expect(fs.readdirSync(directory)).toEqual([id])
    })
})
