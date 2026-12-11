import { expect, test } from "bun:test"
import { SessionID } from "../../src/session/schema"
import {
  prioritizeAttachmentMigration,
  attachmentMigrationPriority,
  finishAttachmentPriority,
} from "../../src/attachment/attachment-priority"

test("switching sessions during a batch preserves the newer priority", () => {
  const first = SessionID.make("ses_first")
  const second = SessionID.make("ses_second")
  prioritizeAttachmentMigration(first)
  expect(attachmentMigrationPriority()).toBe(first)
  prioritizeAttachmentMigration(second)
  finishAttachmentPriority(first)
  expect(attachmentMigrationPriority()).toBe(second)
  finishAttachmentPriority(second)
  expect(attachmentMigrationPriority()).toBeUndefined()
})
