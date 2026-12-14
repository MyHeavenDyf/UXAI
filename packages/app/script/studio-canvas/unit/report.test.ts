import { expect, test } from "bun:test"
import { readJUnit } from "../report"

test("separates self-closing successes from following skipped or failed testcases", () => {
  expect(readJUnit(`<testsuite>
    <testcase name="first &amp; second" assertions="1" />
    <testcase name="excluded"><skipped /></testcase>
    <testcase name="third" assertions="2" />
    <testcase name="broken"><failure message="bad">details</failure></testcase>
    <testcase name="last"></testcase>
  </testsuite>`)).toEqual([
    { name: "first & second", status: "pass" }, { name: "excluded", status: "skip" },
    { name: "third", status: "pass" }, { name: "broken", status: "fail" }, { name: "last", status: "pass" },
  ])
})

test("empty or suite-level error output cannot manufacture passing testcases", () => {
  expect(readJUnit("")).toEqual([])
  expect(readJUnit('<testsuite><error message="Import failed" /></testsuite>')).toEqual([])
})
