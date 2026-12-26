import Quill from "quill"
var Link = Quill.import("formats/link")

export default class ClickableLink extends Link {
    static create(href: string) {
        let node = super.create(href) as HTMLAnchorElement
        node.title = href
        node.addEventListener("click", (e) => {
            e.stopPropagation()
            e.preventDefault()
            // Quill has sanitized the attribute, unlike the original value, which may be a javascript: URL
            window.open(node.href, "_blank", "noopener")
        })
        return node
    }
}
