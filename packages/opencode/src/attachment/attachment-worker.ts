import { Effect, Schedule } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { createAttachmentMigration } from "./attachment-migration"
import { attachmentRoot } from "./attachment-path"
import { attachmentMigrationPriority, finishAttachmentPriority } from "./attachment-priority"

/** The instance cache owns the worker scope; disposal interrupts sleeps and aborts in-flight batches. */
export const makeAttachmentWorker = (timing = { delay: 1000, interval: 5000 }) =>
  InstanceState.make(() =>
    Effect.gen(function* () {
      const migration = createAttachmentMigration({ root: attachmentRoot() })
      const batch = Effect.promise(async (signal) => {
        const preferred = attachmentMigrationPriority()
        if (preferred) {
          const result = await migration.runBatch(preferred, signal)
          if (result.processed || result.paused) return result
          finishAttachmentPriority(preferred)
        }
        return migration.runBatch(undefined, signal)
      }).pipe(Effect.catchCause((cause) => Effect.logWarning("attachment migration batch failed", { cause })))
      yield* batch.pipe(Effect.repeat(Schedule.spaced(timing.interval)), Effect.delay(timing.delay), Effect.forkScoped)
      return migration
    }),
  )
