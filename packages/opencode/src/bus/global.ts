import { EventEmitter } from "events"
import { Identifier } from "@/id/id"
import * as EventReplay from "@/server/event-replay"

export const GLOBAL_REPLAY_SCOPE = "global"

export type GlobalEvent = {
  directory?: string
  project?: string
  workspace?: string
  payload: any
}

class GlobalBusEmitter extends EventEmitter<{
  event: [GlobalEvent]
}> {
  override emit(eventName: "event", event: GlobalEvent): boolean {
    if (event.payload && typeof event.payload === "object" && !("id" in event.payload)) {
      event.payload.id = event.payload.syncEvent?.id ?? Identifier.create("evt", "ascending")
    }
    // 在事件产生处记录回放缓冲：必须在 SSE 订阅者之外，否则所有客户端断开期间
    // 产生的事件不会进入缓冲，重连时 resumed 判定不成立。
    EventReplay.record(GLOBAL_REPLAY_SCOPE, JSON.stringify(event))
    return super.emit(eventName, event)
  }
}

export const GlobalBus = new GlobalBusEmitter()
