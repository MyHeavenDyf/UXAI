import { expect, test } from "bun:test"
import { EditorState } from "prosemirror-state"
import { sanitizeDesignTrace, traceKey, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import { docFromJSON, editorSchema, extractMentionsFromDoc } from "../components/prosemirror-editor/schema"
import { traceSkillAliases, traceSkillCommand, traceSkillInsert, traceSkillSend } from "./skill-trace"

test.skipIf(typeof window === "undefined")("按本次发送的节点追踪 Skill，删除自动项后重选不会误判，恢复草稿不猜来源", () => {
  const previous = Object.getOwnPropertyDescriptor(window, "api")
  const events: DesignTraceEvent[] = []
  Object.defineProperty(window, "api", {
    configurable: true,
    value: { logDesignPreview: (event: DesignTraceEvent) => events.push(event) },
  })
  try {
    const session = "ses_private"
    const name = "octoAgentDesignResourceLibrary"
    const skill = { name, label: "private-label" }
    const create = () => editorSchema.nodes.mention.create({ id: name, type: "skill", ...skill })
    const auto = create()
    const manual = create()
    const doc = (node: typeof auto) => editorSchema.node("doc", null, editorSchema.node("paragraph", null, node))
    const original = doc(auto).toJSON()
    traceSkillInsert(auto, skill, "auto")
    expect(doc(auto).toJSON()).toEqual(original)
    expect(events.map((e) => e.stage)).toEqual(["skill.insert"])
    const state = EditorState.create({ schema: editorSchema })
    const typed = state.apply(state.tr.replaceWith(1, 1, auto).insertText("##AbCd1234##", 2))
    traceSkillCommand(session, name, extractMentionsFromDoc(typed.doc), 1, "msg_private")
    traceSkillInsert(manual, skill, "manual")
    traceSkillCommand(session, name, extractMentionsFromDoc(doc(manual)), 1)
    traceSkillCommand(session, name, extractMentionsFromDoc(docFromJSON(original)), 1)
    traceSkillCommand(session, name, [], 1)
    traceSkillCommand(session, name, extractMentionsFromDoc(doc(auto)), 2)
    traceSkillSend(session, skill, "plan")
    const sent = events.filter((event) => event.stage === "skill.send")
    expect(sent[0].turn).toBe(traceKey("msg_private"))
    expect(sent.map((e) => e.source)).toEqual(["auto", "manual", "unknown", "slash", "unknown", "plan"])
    expect(sent.every((e) => e.session === traceKey(session) && e.skill === name)).toBe(true)
    traceSkillAliases({ skill: { "private-alias": { name } } })
    expect(events.at(-1)).toMatchObject({ stage: "skill.alias", skill: name, skillKey: traceKey("private-alias") })
    expect(events.map(sanitizeDesignTrace)).toEqual(events)
    expect(JSON.stringify(events)).not.toMatch(/private|AbCd1234/)
  } finally {
    if (previous) Object.defineProperty(window, "api", previous)
    else Reflect.deleteProperty(window, "api")
  }
})
