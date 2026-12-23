import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReceiptListDate from "../components/ReceiptListDate";

test("receipt lists show the original recording time in Thailand alongside the document's calendar date", () => {
  for (const [createdAt, time] of [
    ["2026-12-22T07:30:25.000Z", "14:30:25"],
    ["2026-12-22T17:00:00.000Z", "00:00:00"],
    ["2026-12-22T23:59:59.000Z", "06:59:59"],
    ["2026-12-22T14:30:25+07:00", "14:30:25"],
  ]) {
    const html = renderToStaticMarkup(createElement(ReceiptListDate, {
      date: "2026-12-11",
      createdAt,
    }));
    assert.ok(html.includes("<span>2026-12-11</span>"));
    assert.ok(html.includes(`บันทึก ${time} น.`));
    assert.ok(html.includes(`dateTime="${new Date(createdAt).toISOString()}"`));
    assert.ok(html.includes("(เวลาไทย)"));
  }
});

test("receipts without a valid recorded timestamp retain their document date without inventing a time", () => {
  for (const createdAt of [undefined, "", "invalid"]) {
    const html = renderToStaticMarkup(createElement(ReceiptListDate, {
      date: "2026-12-11",
      createdAt,
    }));
    assert.ok(html.includes("2026-12-11"));
    assert.doesNotMatch(html, /<time|บันทึก|Invalid Date/);
  }
});
