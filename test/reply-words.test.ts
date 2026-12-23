/** Telling the reply's echo by its words. The leaks are from real conversations through a laptop's own speakers. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ReplyWords } from "../src/reply-words.ts";

const RULES = "TCP/IP is the set of rules computers use to send data across networks, including the internet.";

/** A reply saying [text] from 10 s. */
function reply(text: string) {
  const words = new ReplyWords();
  words.says(1, text);
  words.playing(1, 10);
  return words;
}

test("scraps of a reply that has just started are its own", () => {
  assert.ok(reply("If you mean “how does it get to the right app?”, IP finds the device.").heard("If you mean", 9.9, 10.9));
  assert.ok(reply(RULES).heard("CPIP.", 10, 11.3));
  assert.ok(reply(RULES).heard("the act", 10.2, 11.4));
  assert.ok(reply(RULES).heard("PCP.", 10, 11.3));
});

test("the caller cutting in isn't", () => {
  for (const said of ["Stop.", "Wait, stop", "What's a port?", "Go back a bit", "What are the rules for that?", "No"]) {
    assert.equal(reply(RULES).heard(said, 10.3, 11.4), false, said);
  }
  assert.equal(reply("Stop and wait is a protocol.").heard("Stop", 10, 10.6), false);
});

test("words count as the reply's only around when it says them", () => {
  assert.ok(reply(RULES).heard("including the internet", 14.5, 16));
  assert.equal(reply(RULES).heard("including the internet", 10, 11), false);
  assert.equal(reply(RULES).heard("rules computers use", 30, 31), false);
  assert.equal(new ReplyWords().heard("rules computers use", 1, 2), false);
});

test("answering a finished question in its own words is the caller", () => {
  const words = reply("So, is it a stack or a queue?");
  words.lasts(1, 2.2);
  // It ends at 12.2 s. A turn's audio starts 0.3 s before its first word.
  for (const after of [0, 0.3, 0.7, 1.4]) {
    assert.equal(words.heard("A queue.", 11.9 + after, 12.8 + after), false, `${after} s after`);
  }
  assert.ok(words.heard("a queue", 11.4, 12.3), "its own last words, as it says them");
});

test("a reply that was stopped says nothing more", () => {
  const words = reply(RULES);
  words.quiet(11);
  assert.equal(words.heard("including the internet", 14.5, 16), false);
});

test("a damaged match counts only while the canceller settles", () => {
  const words = reply(`${RULES} ${RULES}`);
  assert.ok(words.heard("the act", 10.2, 11.4));
  assert.equal(words.heard("the act", 16.8, 18), false);
});
