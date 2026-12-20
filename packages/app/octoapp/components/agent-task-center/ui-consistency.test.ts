import { describe, expect, test } from "bun:test"
import { checkHtmlDeliverable } from "./ui-consistency"

describe("static HTML UI checks", () => {
  test("reports the real static facts of a complete prototype", () => {
    const result = checkHtmlDeliverable(
      "dist/index.html",
      `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Demo</title>
      <style>button:hover{color:red} button:focus{outline:1px solid blue}</style></head>
      <body><h1>Demo</h1><img src="a.png" alt="A"><button>Go</button><input aria-label="Name"></body></html>`,
    )
    expect(result.checks.every((check) => check.passed)).toBe(true)
    expect(result.checks.map((check) => check.id)).toEqual([
      "viewport",
      "styling",
      "alt",
      "doctype",
      "heading",
      "hover",
      "focus",
      "labels",
    ])
  })

  test("lists real failures and leaves optional controls alone", () => {
    const result = checkHtmlDeliverable(
      "dist/index.html",
      `<html><body><img src="a.png"><input name="name"><button>Go</button></body></html>`,
    )
    expect(result.checks.filter((check) => !check.passed).map((check) => check.id)).toEqual([
      "viewport",
      "styling",
      "alt",
      "doctype",
      "heading",
      "hover",
      "focus",
      "labels",
    ])
    expect(
      checkHtmlDeliverable("dist/plain.html", "<!doctype html><html><body><h1>Static</h1></body></html>").checks,
    ).toContainEqual({ id: "hover", category: "interaction", passed: true })
  })
})
