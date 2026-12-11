import { expect, test } from "bun:test"
import { resolveAttachmentRoot } from "../../src/attachment/attachment-path"

test("uses OS data paths while honoring explicit and fallback roots", () => {
  expect(resolveAttachmentRoot({ platform: "darwin", home: "/Users/example", env: {} })).toBe(
    "/Users/example/Library/Application Support/OctoAgent/attachments",
  )
  expect(
    resolveAttachmentRoot({ platform: "win32", home: "C:\\Users\\example", env: { LOCALAPPDATA: "D:\\Local" } }),
  ).toBe("D:\\Local\\OctoAgent\\attachments")
  expect(resolveAttachmentRoot({ platform: "linux", home: "/home/example", env: {} })).toBe(
    "/home/example/.local/share/octo/attachments",
  )
  for (const platform of ["darwin", "linux"] as const) {
    expect(resolveAttachmentRoot({ platform, home: "/home/example", env: { XDG_DATA_HOME: "/custom/data" } })).toBe(
      "/custom/data/octo/attachments",
    )
    expect(
      resolveAttachmentRoot({ platform, home: "/home/example", env: { OCTO_ATTACHMENT_DIR: "/custom/assets" } }),
    ).toBe("/custom/assets")
  }
  expect(() =>
    resolveAttachmentRoot({ platform: "linux", home: "/home/example", env: { OCTO_ATTACHMENT_DIR: "../assets" } }),
  ).toThrow("absolute")
})
