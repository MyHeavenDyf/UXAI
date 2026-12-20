import { describe, expect, test } from "bun:test"
import { checkHtmlDeliverable, renderHtmlChecks } from "./ui-consistency"

describe("static HTML UI checks", () => {
  test("reports the real static facts of a complete prototype", () => {
    const result = checkHtmlDeliverable(
      "dist/index.html",
      `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Demo</title>
      <style>button:hover{color:red} button:focus{outline:1px solid blue}</style></head>
      <body><h1>Demo</h1><img src="a.png" alt="A"><button type="button">Go</button><input aria-label="Name"></body></html>`,
    )
    expect(result.checks.every((check) => check.passed)).toBe(true)
    expect(result.checks.map((check) => check.id)).toEqual([
      "viewport",
      "styling",
      "alt",
      "lang",
      "reduced-motion",
      "doctype",
      "title",
      "heading",
      "duplicate-ids",
      "hover",
      "focus",
      "labels",
      "button-type",
    ])
  })

  test("requires a label for each input rather than one label for the document", () => {
    const partial = checkHtmlDeliverable(
      "dist/index.html",
      '<!doctype html><html lang="en"><head><title>Form</title><style>:hover{}</style></head><body><h1>Form</h1><label for="name">Name</label><input id="name"><input name="email"></body></html>',
    )
    expect(partial.checks.find((check) => check.id === "labels")?.passed).toBe(false)
    const labelled = checkHtmlDeliverable(
      "dist/index.html",
      '<!doctype html><html lang="en"><head><title>Form</title><style>:hover{}</style></head><body><h1>Form</h1><label>Name <input name="name"></label><input aria-label="Email"></body></html>',
    )
    expect(labelled.checks.find((check) => check.id === "labels")?.passed).toBe(true)
  })

  test("uses a sandboxed rendered iframe for DOM-level checks", async () => {
    const result = await renderHtmlChecks(
      "dist/index.html",
      '<!doctype html><html lang="en"><head><title>Demo</title><style>:hover{}</style></head><body><h1>Demo</h1><button type="button">Go</button><input aria-label="Name"></body></html>',
    )
    expect(result.checks.every((check) => check.passed)).toBe(true)
    expect(result.checks.map((check) => check.id)).toEqual([
      "render-body",
      "render-heading",
      "render-controls",
      "render-overflow",
    ])
    const unnamed = await renderHtmlChecks(
      "dist/index.html",
      '<!doctype html><html lang="en"><head><title>Demo</title></head><body><h1>Demo</h1><button type="button"></button></body></html>',
    )
    expect(unnamed.checks.find((check) => check.id === "render-controls")?.passed).toBe(false)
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
      "lang",
      "doctype",
      "title",
      "heading",
      "hover",
      "focus",
      "labels",
      "button-type",
    ])
    expect(
      checkHtmlDeliverable("dist/plain.html", "<!doctype html><html><body><h1>Static</h1></body></html>").checks,
    ).toContainEqual({ id: "hover", category: "interaction", passed: true })
  })
})
