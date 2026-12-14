export function draftAttachmentURL(id: string) {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error("Invalid draft attachment ID")
  return `draft-attachment://${id}`
}

export async function readDraftAttachmentURL(url: string) {
  const id = url.slice("draft-attachment://".length)
  if (url !== draftAttachmentURL(id)) throw new Error("Invalid draft attachment reference")
  const blob = await createDraftAttachmentStore().get(id)
  if (!blob) throw new Error("Draft attachment is missing. Select the file again.")
  return blob
}

export async function removeDraftAttachmentURLs(urls: string[]) {
  const ids = urls.flatMap((url) => {
    const prefix = "draft-attachment://"
    if (!url.startsWith(prefix)) return []
    const id = url.slice(prefix.length)
    if (!/^[a-z0-9_-]+$/i.test(id)) return []
    if (url !== draftAttachmentURL(id)) return []
    return [id]
  })
  if (!ids.length) return
  await createDraftAttachmentStore().removeMany(ids)
}

/** Blob persistence is separate from prompt JSON, so drafts do not embed binary Base64. */
export function createDraftAttachmentStore(name = "octo-draft-attachments") {
  const run = async (mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => request.result.createObjectStore("files")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const transaction = db.transaction("files", mode)
        const request = action(transaction.objectStore("files"))
        // Resolve only after commit, not after the request alone has succeeded.
        transaction.oncomplete = () => resolve(request.result)
        transaction.onabort = () => reject(transaction.error ?? new Error("Draft attachment transaction aborted"))
        transaction.onerror = () => reject(transaction.error ?? request.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    async put(id: string, file: Blob) {
      if (!id || file.size > 100 * 1024 * 1024) throw new Error("Invalid draft attachment")
      await run("readwrite", (store) => store.put(file, id))
    },
    async get(id: string) {
      const value = await run("readonly", (store) => store.get(id))
      if (value === undefined) return
      if (!(value instanceof Blob)) throw new Error("Invalid stored draft attachment")
      return value
    },
    async remove(id: string) {
      await run("readwrite", (store) => store.delete(id))
    },
    async removeMany(ids: string[]) {
      if (!ids.length) return
      await run("readwrite", (store) => {
        const requests = ids.map((id) => store.delete(id))
        return requests.at(-1)!
      })
    },
  }
}
