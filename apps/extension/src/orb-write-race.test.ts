import assert from "node:assert/strict";
import test from "node:test";
import { asOrbNotifyState, createOrbStateWriter, MAX_SEEN_IDS } from "./orb-notifications.ts";

function worker() {
  let saved = asOrbNotifyState(null);
  let fail = false;
  const writer = createOrbStateWriter(
    async () => structuredClone(saved),
    async (value) => {
      if (fail) throw new Error("storage unavailable");
      saved = structuredClone(value);
    },
  );
  return {
    push: (id: string, createdAt = "now") => writer.recordSeen({ id, createdAt }),
    poll: (seenIds: string[]) => writer.setState({ ...saved, cursor: "updated", seenIds }),
    state: () => saved,
    setFailure: (value: boolean) => { fail = value; },
  };
}

test("concurrent pushes retain each occurrence once", async () => {
  const w = worker();
  await Promise.all(Array.from({ length: 100 }, (_, i) => w.push(String(i % 50))));
  assert.deepEqual(w.state().seenIds, Array.from({ length: 50 }, (_, i) => i + ":now"));
  await w.push("0", "later");
  assert.equal(w.state().seenIds.at(-1), "0:later");
});

test("overlapping poll and push keep both keys and the poll cursor in either order", async () => {
  for (const first of [true, false]) {
    const w = worker();
    await Promise.all(first ? [w.poll(["poll"]), w.push("a")] : [w.push("a"), w.poll(["poll"])]);
    assert.deepEqual(w.state().seenIds.slice().sort(), ["a:now", "poll"]);
    assert.equal(w.state().cursor, "updated");
  }
});

test("a storage failure does not stall later writes", async () => {
  const w = worker();
  w.setFailure(true);
  await assert.rejects(w.poll([]), /storage unavailable/);
  w.setFailure(false);
  await w.push("b");
  assert.deepEqual(w.state().seenIds, ["b:now"]);
});

test("at capacity a new push survives a stale watcher write", async () => {
  const w = worker();
  const full = Array.from({ length: MAX_SEEN_IDS }, (_, i) => String(i));
  await w.poll(full);
  await Promise.all([w.push("a"), w.poll(full)]);
  assert.equal(w.state().seenIds.length, MAX_SEEN_IDS);
  assert.ok(w.state().seenIds.includes("a:now"));
});
