import express from "express"
import { AddressInfo } from "net"
import { describe, expect, it, vi } from "vitest"
import { isPublicAddress, parseExternalAssetURL, serveExternalAssets } from "./external-assets"

describe("isPublicAddress", () => {
    it.each(["1.1.1.1", "93.184.215.14", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"])(
        "accepts %s",
        (address) => {
            expect(isPublicAddress(address)).toBe(true)
        },
    )

    it.each([
        ["loopback", "127.0.0.1"],
        ["loopback range", "127.255.255.254"],
        ["unspecified", "0.0.0.0"],
        ["private 10/8", "10.0.0.1"],
        ["private 172.16/12", "172.31.255.255"],
        ["private 192.168/16", "192.168.1.1"],
        ["link-local", "169.254.1.1"],
        ["metadata", "169.254.169.254"],
        ["CGNAT", "100.64.0.1"],
        ["CGNAT upper end", "100.127.255.255"],
        ["multicast", "224.0.0.1"],
        ["broadcast", "255.255.255.255"],
        ["IPv6 loopback", "::1"],
        ["IPv6 unspecified", "::"],
        ["IPv6 link-local", "fe80::1"],
        ["IPv6 link-local with a zone", "fe80::1%eth0"],
        ["IPv6 unique local", "fd00::1"],
        ["IPv6 metadata", "fd00:ec2::254"],
        ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
        ["IPv4-mapped private in hex", "::ffff:a00:1"],
        ["NAT64", "64:ff9b::7f00:1"],
        ["6to4", "2002:7f00:1::"],
        ["Teredo", "2001::1"],
        ["a hostname", "localhost"],
        ["an empty string", ""],
    ])("refuses %s", (_description, address) => {
        expect(isPublicAddress(address)).toBe(false)
    })
})

describe("parseExternalAssetURL", () => {
    it.each([
        "http://example.com/image.png",
        "https://example.com/image.png?size=1",
        "https://example.com:443/image.png",
        "http://1.1.1.1/image.png",
        "http://[2606:4700:4700::1111]/image.png",
    ])("accepts %s", (src) => {
        expect(parseExternalAssetURL(src)?.href).toBe(new URL(src).href)
    })

    it.each([
        ["a missing value", undefined],
        ["a repeated parameter", ["http://example.com/", "http://example.com/"]],
        ["a relative URL", "/assets/image.png"],
        ["the file scheme", "file:///etc/passwd"],
        ["the ftp scheme", "ftp://example.com/image.png"],
        ["the data scheme", "data:image/png;base64,AA=="],
        ["a non-default port", "http://example.com:8080/image.png"],
        ["the port of the other scheme", "https://example.com:80/image.png"],
        ["loopback", "http://127.0.0.1/"],
        ["private", "http://192.168.1.1/"],
        ["metadata", "http://169.254.169.254/latest/meta-data/"],
        ["CGNAT", "http://100.100.100.100/"],
        ["decimal IPv4", "http://2130706433/"],
        ["hex IPv4", "http://0x7f000001/"],
        ["octal IPv4", "http://0177.0.0.1/"],
        ["short IPv4", "http://127.1/"],
        ["bracketed IPv6 loopback", "http://[::1]/"],
        ["bracketed unique local IPv6", "http://[fd00::1]/"],
        ["bracketed IPv4-mapped IPv6", "http://[::ffff:127.0.0.1]/"],
    ])("refuses %s", (_description, src) => {
        expect(parseExternalAssetURL(src)).toBe(null)
    })
})

describe("GET /assets/external", () => {
    it("answers 502 when a hostname resolves to loopback, and keeps running", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
        const app = express()
        serveExternalAssets(app)
        const server = app.listen(0, "127.0.0.1")
        await new Promise((resolve) => server.once("listening", resolve))
        const get = (src: string) => {
            const { port } = server.address() as AddressInfo
            return fetch(`http://127.0.0.1:${port}/assets/external?src=${encodeURIComponent(src)}`)
        }
        try {
            expect((await get("http://localhost/image.png")).status).toBe(502)
            expect((await get("https://localhost/image.png")).status).toBe(502)
            // A refused connection would also give a 502, so check that it never got that far
            expect(warn.mock.calls.flat()).toEqual([
                expect.stringContaining("Refusing to connect to non-public address of localhost"),
                expect.stringContaining("Refusing to connect to non-public address of localhost"),
            ])
            expect((await get("http://127.0.0.1/image.png")).status).toBe(400)
        } finally {
            warn.mockRestore()
            server.closeAllConnections()
            await new Promise((resolve) => server.close(resolve))
        }
    })
})
