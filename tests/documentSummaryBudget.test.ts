import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateAdaptiveSummaryGroup,
  SummaryOutputLimitError,
} from "../src/documentSummaryBudget.ts";

type Item = { id: string; content: string };

const render = (items: readonly Item[]) => items.map((item) => item.content).join("|");

test("adaptive retry bisects a group and preserves ordered source coverage", async () => {
  const items: Item[] = ["a", "b", "c", "d"].map((content, index) => ({
    id: String(index),
    content,
  }));
  const calls: string[] = [];
  const results = await generateAdaptiveSummaryGroup(
    items,
    render,
    async (prompt) => {
      calls.push(prompt);
      if (prompt.length > 2) throw new SummaryOutputLimitError();
      return `summary:${prompt}`;
    },
    (item) => item.content.length > 1
      ? [{ ...item, content: item.content.slice(0, 1) }, { ...item, content: item.content.slice(1) }]
      : [],
  );

  assert.deepEqual(results.map((result) => result.content), ["summary:a|b", "summary:c|d"]);
  assert.deepEqual(results.flatMap((result) => result.items.map((item) => item.id)), ["0", "1", "2", "3"]);
  assert.ok(calls.length > 1);
});

test("adaptive retry splits one oversized item but keeps it as one coverage unit", async () => {
  const item: Item = { id: "source-1", content: "abcdefgh" };
  const results = await generateAdaptiveSummaryGroup(
    [item],
    render,
    async (prompt) => {
      const value = prompt.replace(/^.*?\n/u, "");
      if (value.length > 4) throw new SummaryOutputLimitError();
      return `summary:${value}`;
    },
    (source) => {
      const midpoint = Math.floor(source.content.length / 2);
      return midpoint > 0 && midpoint < source.content.length
        ? [
            { ...source, content: source.content.slice(0, midpoint) },
            { ...source, content: source.content.slice(midpoint) },
          ]
        : [];
    },
  );

  assert.equal(results.length, 1);
  assert.deepEqual(results[0].items, [item]);
  assert.match(results[0].content, /summary:abcd/u);
  assert.match(results[0].content, /summary:efgh/u);
});

test("ordinary model errors are not retried or hidden", async () => {
  const item: Item = { id: "source-1", content: "text" };
  let calls = 0;
  await assert.rejects(
    generateAdaptiveSummaryGroup(
      [item],
      render,
      async () => {
        calls += 1;
        throw new Error("connection refused");
      },
      () => [{ ...item, content: "a" }, { ...item, content: "b" }],
    ),
    /connection refused/u,
  );
  assert.equal(calls, 1);
});

test("a truncated unsplittable source fails explicitly", async () => {
  const item: Item = { id: "source-1", content: "x" };
  await assert.rejects(
    generateAdaptiveSummaryGroup(
      [item],
      render,
      async () => { throw new SummaryOutputLimitError(); },
      () => [],
    ),
    /could not be split/u,
  );
});
