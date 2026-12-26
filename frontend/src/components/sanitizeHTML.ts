import sh, { Attributes } from "sanitize-html"

const sanitizeConfig = {
    allowedTags: [
        "b",
        "i",
        "em",
        "strong",
        "a",
        "br",
        "p",
        "ul",
        "li",
        "ol",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "pre",
        "code",
    ],
    allowedAttributes: {
        a: ["href", "target"],
    },
    transformTags: {
        a: (tagName: string, attribs: Attributes) => {
            return {
                tagName,
                attribs: { ...attribs, target: "_blank" },
            }
        },
    },
}

export function isURL(str: string) {
    if (str.length >= 2083 || !/^(https?|ftp):\/\/\S+$/i.test(str)) return false
    try {
        const { hostname } = new URL(str)
        return hostname === "localhost" || hostname.includes(".")
    } catch {
        return false
    }
}

const MAX_LINK_LENGTH = 30

export function createLinkHTML(url: string, text?: string) {
    return createAnchorElement(url, text).outerHTML
}

function createAnchorElement(url: string, text?: string) {
    if (text === undefined) {
        text = url.length > MAX_LINK_LENGTH ? url.slice(0, MAX_LINK_LENGTH - 2) + "..." : url
    }
    const anchorNode = document.createElement("a")
    anchorNode.textContent = text
    anchorNode.href = url
    return anchorNode
}

function linkify(htmlText: string) {
    helperElem.innerHTML = htmlText
    for (let e of helperElem.childNodes) {
        if (e instanceof Text) {
            const urls = e.data.split(" ").filter(isURL)
            if (urls.length) {
                const url = urls[0]
                const [before, after] = e.data.split(url).map((t) => new Text(t))
                const anchorNode = createAnchorElement(url)
                e.replaceWith(before, anchorNode, after)
            }
        }
    }
    return helperElem.innerHTML
}

export function sanitizeHTML(html: string, shouldLinkify?: boolean) {
    if (shouldLinkify) {
        html = linkify(sh(html, sanitizeConfig))
    }
    return sh(html, sanitizeConfig)
}

const helperElem = document.createElement("span")

// Contents of a template are inert. In a normal element, even a detached one, <img onerror> in the HTML would run.
const inertElem = document.createElement("template")

export function toPlainText(html: string) {
    inertElem.innerHTML = html.replaceAll("<br>", "\n")
    return inertElem.content.textContent || ""
}
