import type { SessionID } from "../session/schema"

const priority: { sessionID?: SessionID } = {}
export const prioritizeAttachmentMigration = (sessionID: SessionID) => {
  priority.sessionID = sessionID
}
export const attachmentMigrationPriority = () => priority.sessionID
export const finishAttachmentPriority = (sessionID: SessionID) => {
  if (priority.sessionID === sessionID) priority.sessionID = undefined
}
