import { StorageBackend } from "./config"
import { getSignedLocalPutUrl } from "./local-assets"
import { getSignedPutUrl as s3GetSignedPutUrl } from "./s3"

export const createGetSignedPutUrl = (storageBackend: StorageBackend): ((key: string) => string) =>
    storageBackend.type === "AWS" ? s3GetSignedPutUrl : getSignedLocalPutUrl
