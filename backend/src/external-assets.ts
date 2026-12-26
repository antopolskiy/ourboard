import dns from "dns"
import { Express } from "express"
import http from "http"
import https from "https"
import net from "net"
import { Transform } from "stream"
import { pipeline } from "stream/promises"

const MAX_BYTES = 25 * 1024 * 1024
const TIMEOUT_MS = 20 * 1000

const nonPublic = new net.BlockList()
for (const [address, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 3],
] as const) {
    nonPublic.addSubnet(address, prefix, "ipv4")
}
// Transition and documentation ranges inside 2000::/3, some of which embed an IPv4 address
nonPublic.addSubnet("2001::", 23, "ipv6")
nonPublic.addSubnet("2001:db8::", 32, "ipv6")
nonPublic.addSubnet("2002::", 16, "ipv6")

const globalUnicastV6 = new net.BlockList()
globalUnicastV6.addSubnet("2000::", 3, "ipv6")

export function isPublicAddress(address: string): boolean {
    switch (net.isIP(address)) {
        case 4:
            return !nonPublic.check(address, "ipv4")
        case 6:
            return globalUnicastV6.check(address, "ipv6") && !nonPublic.check(address, "ipv6")
        default:
            return false
    }
}

export function parseExternalAssetURL(src: unknown): URL | null {
    if (typeof src !== "string" || !URL.canParse(src)) return null
    const url = new URL(src)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    // A non-default port is more likely an internal service than an image
    if (url.port !== "") return null
    const host = url.hostname.replace(/^\[|\]$/g, "")
    if (net.isIP(host) && !isPublicAddress(host)) return null
    return url
}

// Checks the address the socket actually connects to, so a hostname can't resolve to something else in between
const publicLookup: net.LookupFunction = (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, "")
        if (addresses.length === 0 || !addresses.every((a) => isPublicAddress(a.address))) {
            return callback(new Error(`Refusing to connect to non-public address of ${hostname}`), "")
        }
        if (options.all) return callback(null, addresses)
        callback(null, addresses[0].address, addresses[0].family)
    })
}

function get(url: URL, signal: AbortSignal): Promise<http.IncomingMessage> {
    const protocol = url.protocol === "https:" ? https : http
    return new Promise((resolve, reject) => {
        protocol
            .get(url, { lookup: publicLookup, signal, agent: false }, resolve)
            .on("error", reject)
            .on("close", () => reject(new Error("Connection closed without a response")))
    })
}

function limitBytes(max: number) {
    let total = 0
    return new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            total += chunk.length
            if (total > max) callback(new Error(`External asset is over ${max} bytes`))
            else callback(null, chunk)
        },
    })
}

/** Fetches an image for a client that can't read it directly because of CORS. */
export function serveExternalAssets(app: Express) {
    app.get("/assets/external", async (req, res) => {
        const url = parseExternalAssetURL(req.query.src)
        if (!url) {
            return res.sendStatus(400)
        }
        try {
            const upstream = await get(url, AbortSignal.timeout(TIMEOUT_MS))
            const contentType = upstream.headers["content-type"] ?? ""
            if (upstream.statusCode !== 200 || !contentType.toLowerCase().startsWith("image/")) {
                upstream.destroy()
                return res.sendStatus(502)
            }
            res.setHeader("Content-Type", contentType)
            res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'")
            await pipeline(upstream, limitBytes(MAX_BYTES), res)
        } catch (e) {
            console.warn(`Fetching external asset failed: ${e}`)
            if (!res.headersSent) res.sendStatus(502)
            else res.destroy()
        }
    })
}
