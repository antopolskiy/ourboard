import { expect, test } from "@playwright/test"
import { CrdtEnabled, newText } from "../../../common/src/domain"
import { sleep } from "../../../common/src/sleep"
import { BoardApi } from "../pages/BoardApi"
import { navigateToBoard, navigateToNewBoard } from "../pages/BoardPage"

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

test.describe("Untrusted board content", () => {
    // The content security policy would stop these scripts as well. Without it, the tests show that nothing tries to run them.
    test.use({ bypassCSP: true })

    test("HTML in a note runs no scripts", async ({ page, browser }) => {
        const Api = BoardApi(page)
        const { id, accessToken } = await Api.createBoard({ name: "Security test board" })
        await Api.createNote(accessToken, id, `<img src=x onerror="document.body.dataset.hacked = 'true'">`)
        await Api.createNote(accessToken, id, "Harmless note")

        const board = await navigateToBoard(page, browser, id)
        await expect(board.getNote("Harmless note")).toBeVisible()
        await expect(page.getByTestId("item-note")).toHaveCount(2)
        await sleep(1000)
        await expect(page.locator("body")).not.toHaveAttribute("data-hacked")
    })

    test("A javascript: link in collaborative text runs no scripts", async ({ page, browser }) => {
        await navigateToNewBoard(page, browser)
        const link = "javascript:void((window.opener || window).document.body.dataset.hacked = 'true')"
        const text = { ...newText(CrdtEnabled), textAsDelta: [{ insert: "Click me", attributes: { link } }] }
        await page.evaluate(
            (items) => {
                const clipboardData = new DataTransfer()
                clipboardData.setData("application/rboard", items)
                // Firefox ignores the clipboardData of a synthetic ClipboardEvent
                document.dispatchEvent(Object.assign(new Event("paste"), { clipboardData }))
            },
            JSON.stringify({ items: [text], connections: [] }),
        )

        const opened = page.context().waitForEvent("page")
        await page.getByTestId("item-text").getByText("Click me").click()
        expect((await opened).url()).toBe("about:blank")
        await sleep(1000)
        await expect(page.locator("body")).not.toHaveAttribute("data-hacked")
    })
})

test("Content security policy allows normal use and blocks injected scripts", async ({ page, browser }) => {
    const violations: string[] = []
    page.on("console", (message) => {
        if (message.text().startsWith("CSP violation")) violations.push(message.text())
    })
    await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (e) => {
            console.log("CSP violation", e.violatedDirective, e.blockedURI)
        })
    })

    const board = await navigateToNewBoard(page, browser)
    await board.createNoteWithText(100, 200, "A note")
    await board.createText(100, 400, "Collaborative text")

    await test.step("Upload an image", async () => {
        const dataTransfer = await page.evaluateHandle((png) => {
            const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
            const data = new DataTransfer()
            data.items.add(new File([bytes], "image.png", { type: "image/png" }))
            return data
        }, png)
        await board.board.dispatchEvent("drop", { dataTransfer })
        await expect(page.getByTestId("item-image").locator("img")).toHaveAttribute("src", /^\/assets\//)
        await sleep(1000) // for the server to receive the final image URL
    })

    await test.step("Open the board again", async () => {
        await page.reload()
        await expect(board.getNote("A note")).toBeVisible()
        await expect(board.getText("Collaborative text")).toBeVisible()
        const image = page.getByTestId("item-image").locator("img")
        await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1)
        expect(violations).toEqual([])
    })

    await test.step("Inject a script", async () => {
        await page.evaluate(() => {
            const html = `<img src="x" onerror="document.body.dataset.hacked = 'true'">`
            document.body.insertAdjacentHTML("beforeend", html)
        })
        await expect.poll(() => violations).toEqual([expect.stringContaining("script-src")])
        await expect(page.locator("body")).not.toHaveAttribute("data-hacked")
    })
})
