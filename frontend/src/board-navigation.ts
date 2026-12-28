import { HarmajaRouter, Navigator } from "harmaja-router"
import * as L from "lonna"
import { Board, BoardStub, EventFromServer } from "../../common/src/domain"
import { Dispatch } from "./store/server-connection"

export const BOARD_PATH = "/b/:boardId"
export const ROOT_PATH = "/"

export const Routes = {
    [ROOT_PATH]: () => ({ page: "Dashboard" as const }),
    [BOARD_PATH]: ({ boardId }: { boardId: string }) => ({ page: "Board" as const, boardId }),
    "": () => ({ page: "NotFound" as const }),
}
export type Routes = typeof Routes

export function BoardNavigation() {
    const result = HarmajaRouter(Routes)

    const nicknameFromURL = new URLSearchParams(location.search).get("nickname")
    if (nicknameFromURL) {
        localStorage.nickname = nicknameFromURL
        const search = new URLSearchParams(location.search)
        search.delete("nickname")
        document.location.search = search.toString()
    }

    const boardId = L.view(result, (r) => (r.page === "Board" ? r.boardId : undefined))

    return {
        boardId,
        page: result,
    }
}

export function createBoardAndNavigate(
    newBoard: Board | BoardStub,
    dispatch: Dispatch,
    navigator: Navigator<Routes>,
    serverEvents: L.EventStream<EventFromServer>,
) {
    let password: string | undefined = localStorage.boardCreationPassword
    const add = () => dispatch({ action: "board.add", payload: newBoard, password })
    serverEvents.forEach((e) => {
        if (e.action === "board.add.ack" && e.boardId === newBoard.id) {
            if (password) localStorage.boardCreationPassword = password
            navigator.navigateByParams(BOARD_PATH, { boardId: newBoard.id })
        }
        if (e.action === "board.add.denied" && e.boardId === newBoard.id) {
            const message = password ? "Wrong password. Try again:" : "Password for creating boards:"
            password = window.prompt(message)?.trim() || undefined
            // The page stands still while asking. If the connection was lost meanwhile, that has to be noticed first.
            if (password) setTimeout(add, 200)
        }
    })
    add()
}
