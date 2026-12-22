import assert from "node:assert/strict";
import test from "node:test";
import { ISLAND_STYLE } from "./mika-island.ts";
import { mikaSize, validMikaSize, callPose, mikaFrame, mikaSide, MIKA_STYLE, receiptEligible } from "./mika.ts";
import type { CallIslandState, OrbNotificationItem } from "./orb-notifications.ts";

test("turns inward with a dead band at the viewport midpoint", () => {
  assert.equal(mikaSide(498,1000,"right"), "right");
  assert.equal(mikaSide(506,1000,"left"), "left");
  assert.equal(mikaSide(450,1000,"right"), "left");
  assert.equal(mikaSide(560,1000,"left"), "right");
  assert.equal(mikaFrame("ring","right").flip,false);
  assert.equal(mikaFrame("idle","right").flip,true);
  for (const pose of ["sleep","receipt"] as const) {
    assert.notEqual(mikaFrame(pose,"right").index,mikaFrame(pose,"left").index);
  }
});

test("only a connected call gets the headset, including reconnection", () => {
  const call: CallIslandState = {callId:"id",phase:"active",peerName:"A",peerHandle:"@a",peerAvatar:null,startedAtMs:null,muted:false};
  assert.equal(callPose(call),"phone");
  assert.equal(callPose({...call,phase:"incoming"}),"ring");
  assert.equal(callPose({...call,phase:"ended"}),"idle");
  assert.equal(callPose({...call,startedAtMs:1,reconnecting:true}),"headset");
});

test("receipt pose rejects ambiguous, stale, fake, outbound and unrelated alerts", () => {
  const now = 100000;
  const item: OrbNotificationItem = {id:"n",title:"USDC Received",type:"payment",category:"payment",body:"",summary:"",url:"/activity",assetSymbol:"USDC",createdAt:new Date(now).toISOString()};
  assert.ok(receiptEligible(item,now));
  assert.ok(!receiptEligible(item,now+90001));
  for (const patch of [{title:"Payment Waiting"},{title:"Payment Sent"},{category:"chat"},{assetSymbol:"ETH"},
    {id:"push-1"},{id:"test-1"},{id:""},{type:"message"},{createdAt:"invalid"}]) {
    assert.equal(receiptEligible({...item,...patch},now),false);
  }
});

test("companion size respects supported bounds and defaults safely", () => {
  for (const value of [60, 75, 80, 100]) assert.equal(mikaSize(value), value);
  for (const value of [null, undefined, "90", 59, 101, 81.5, NaN, Infinity]) {
    assert.equal(validMikaSize(value), false);
    assert.equal(mikaSize(value), 80);
  }
});

test("Mika call pill keeps Fazer avatar visible and enables live wave shimmer on caller name", () => {
  assert.ok(!ISLAND_STYLE.includes("content:attr(data-initial)"));
  assert.ok(!ISLAND_STYLE.includes(".notify-avatar"));
  assert.ok(ISLAND_STYLE.includes("animation:fazer-call-shimmer"));
  assert.ok(MIKA_STYLE.includes("image-rendering:auto"));
  assert.ok(!MIKA_STYLE.includes("image-rendering:pixelated"));
  assert.ok(MIKA_STYLE.includes(".mika-body"));
  assert.ok(MIKA_STYLE.includes("pointer-events:auto"));
});
