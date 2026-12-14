import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { ARTIFACTS, ROLE_AGENTS, ROLES } from "@/collab/roles"

// 单一事实源锚定:角色名单四处分布(roles/agent.ts 白名单/lead 菜单/prompt 文件),
// 本文件钉死 roles 与 lead 菜单的同步——菜单拼错角色名或删行失同步都在此爆。
const menu = readFileSync(path.join(import.meta.dirname, "../../src/agent/prompt/octo_collab.txt"), "utf8")

describe("collab roles (single source of truth)", () => {
  test("ARTIFACTS and ROLE_AGENTS derive from ROLES", () => {
    expect([...ROLE_AGENTS].sort()).toEqual(Object.keys(ROLES).sort())
    expect(Object.keys(ARTIFACTS).sort()).toEqual(Object.keys(ROLES).sort())
    for (const role of Object.values(ROLES)) expect(role.artifact).toBe(ARTIFACTS[role.name])
  })

  test("lead prompt menu stays in sync with the roster", () => {
    // collab_note(信箱工具)与 collab_warning(task 返回提醒标签)是非角色标识符,排除;
    // 其余 collab_* 标识符必须是池内角色(新增 collab_* 命名的工具/标签时在此补)
    const NON_ROLE = new Set(["collab_note", "collab_warning"])
    const mentioned = [...new Set(menu.match(/collab_[a-z_]+/g) ?? [])].filter((name) => !NON_ROLE.has(name))
    expect(mentioned.every((name) => ROLE_AGENTS.has(name))).toBe(true)
    // 反向:池内每个角色都要出现在菜单(防删行失同步)
    for (const name of ROLE_AGENTS) expect(menu.includes(name)).toBe(true)
  })

  test("every role carries selection metadata for the lead menu", () => {
    for (const role of Object.values(ROLES)) {
      expect(role.description.trim().length).toBeGreaterThan(4)
      expect(["serial", "parallel"]).toContain(role.parallel)
    }
  })
})
