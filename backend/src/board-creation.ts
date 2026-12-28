import { createHash, timingSafeEqual } from "crypto"

const sha256 = (text: string) => createHash("sha256").update(text).digest()

export const isCreationPasswordRequired = () => !!process.env.BOARD_CREATION_PASSWORD

/** Anyone may create boards unless BOARD_CREATION_PASSWORD is set */
export function mayCreateBoards(password: unknown): boolean {
    const required = process.env.BOARD_CREATION_PASSWORD
    if (!required) return true
    return typeof password === "string" && timingSafeEqual(sha256(password), sha256(required))
}
