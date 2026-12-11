import { expect, test } from "bun:test"
import { pathToFileURL } from "node:url"
import { symlink } from "node:fs/promises"
import { tmpdir } from "../fixture/fixture"
import { readLegacyAttachmentFile } from "../../src/attachment/attachment-legacy-file"

test("legacy file reads are bounded and reject remote hosts, symlinks and missing files", async () => {
  await using tmp = await tmpdir()
  const file = tmp.path + "/中文 #.bin"
  await Bun.write(file, Buffer.from([0, 255, 1]))
  expect(await readLegacyAttachmentFile(pathToFileURL(file).href, 3)).toEqual(Buffer.from([0, 255, 1]))
  await expect(readLegacyAttachmentFile(pathToFileURL(file).href, 2)).rejects.toThrow("size limit")
  await expect(readLegacyAttachmentFile("file://remote-server/share/file", 3)).rejects.toThrow("Unsupported")
  await expect(readLegacyAttachmentFile(pathToFileURL(tmp.path + "/missing").href, 3)).rejects.toThrow("ENOENT")
  await symlink(file, tmp.path + "/link")
  await expect(readLegacyAttachmentFile(pathToFileURL(tmp.path + "/link").href, 3)).rejects.toThrow("regular file")
})
