import { describe, expect, test } from "bun:test"
import {
  clearAuth,
  setAuth,
  syncAuthFromLoginSuccess,
  syncFromStorage,
  type AuthTransitionDetail,
} from "./auth"

describe("auth transitions", () => {
  test("distinguishes refresh, sign-out and account switch", () => {
    const events: AuthTransitionDetail[] = []
    const listener = (event: Event) => events.push((event as CustomEvent<AuthTransitionDetail>).detail)
    window.addEventListener("octo:auth-transition", listener)
    try {
      localStorage.setItem("uiplusToken", "token-1")
      localStorage.setItem("uiplusCookie", "cookie-1")
      localStorage.setItem("userInfo", JSON.stringify({ uid: "u1", account: "account-a" }))
      syncFromStorage()

      setAuth({ token: "token-2" })
      clearAuth("expired")
      syncAuthFromLoginSuccess("token-3", "cookie-2", { uid: "u1", account: "account-a" })
      syncAuthFromLoginSuccess("token-4", "cookie-3", { uid: "u2", account: "account-b" })

      expect(events.map((event) => event.type)).toEqual(["refresh", "sign-out", "sign-in", "account-switch"])
      expect(events[0]?.previous).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[0]?.next).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[0]?.tokenChanged).toBe(true)
      expect(events[1]?.reason).toBe("expired")
      expect(events[3]?.previous).toMatchObject({ uid: "u1", account: "account-a" })
      expect(events[3]?.next).toMatchObject({ uid: "u2", account: "account-b" })
    } finally {
      window.removeEventListener("octo:auth-transition", listener)
      localStorage.clear()
      syncFromStorage()
    }
  })
})
