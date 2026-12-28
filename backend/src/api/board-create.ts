import * as t from "io-ts"
import { NonEmptyString } from "io-ts-types"
import { badRequest, ok } from "typera-common/response"
import { body } from "typera-express/parser"
import {
    Board,
    BoardAccessPolicyCodec,
    CrdtDisabled,
    CrdtEnabled,
    newBoard,
    optional,
} from "../../../common/src/domain"
import { mayCreateBoards } from "../board-creation"
import { addBoard } from "../board-state"
import { apiTokenHeader, route } from "./utils"
import { getConfig } from "../config"
/**
 * Creates a new board.
 *
 * @tags Board
 */
export const boardCreate = route
    .post("/api/v1/board")
    .use(apiTokenHeader)
    .use(body(t.type({ name: NonEmptyString, accessPolicy: BoardAccessPolicyCodec, crdt: optional(t.literal(true)) })))
    .handler(async (request) => {
        if (!mayCreateBoards(request.headers.API_TOKEN)) {
            return badRequest("API_TOKEN header must contain the password for creating boards")
        }
        const crdt = (getConfig().crdt === "true" || request.body.crdt) ?? false
        let board: Board = newBoard(request.body.name, crdt ? CrdtEnabled : CrdtDisabled, request.body.accessPolicy)
        const boardWithHistory = await addBoard(board, true)
        return ok({ id: boardWithHistory.board.id, accessToken: boardWithHistory.accessTokens[0] })
    })
