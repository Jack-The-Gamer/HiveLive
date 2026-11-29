import { describe, expect, it } from "vitest";
import { announceFromPeer, createIndexIdentity, IndexChannel } from "../src/node/p2p-channel.js";
import type { P2pAnnounce } from "../src/p2p-index.js";

describe("index exchange", () => {
  it("encrypts a listing so the title is not on the wire, and only the signing key can open it", () => {
    const dialerId = createIndexIdentity();
    const listenerId = createIndexIdentity();
    const dialer = IndexChannel.dialer(dialerId);
    const listener = IndexChannel.listener(listenerId);

    listener.takeHello(dialer.hello());
    dialer.takeHello(listener.hello());

    const title = "Night of the Living Dead";
    const body: P2pAnnounce = {
      peerId: dialerId.peerId,
      entries: [],
    };
    const json = Buffer.from(JSON.stringify({ ...body, title }));
    const sealed = dialer.seal(json);
    expect(sealed.toString("utf8")).not.toContain(title);
    expect(announceFromPeer(listener.open(sealed), listener.remotePeerId()).peerId).toBe(dialerId.peerId);
    expect(listener.remotePeerId()).toBe(dialerId.peerId);

    const tampered = Buffer.from(dialer.hello());
    tampered.writeUInt8(tampered.readUInt8(40) ^ 0xff, 40);
    const fresh = IndexChannel.listener(listenerId);
    expect(() => fresh.takeHello(tampered)).toThrow(/wasn't signed/);
  });

  it("refuses a listing that names a different peer than the key", () => {
    const dialerId = createIndexIdentity();
    const listenerId = createIndexIdentity();
    const dialer = IndexChannel.dialer(dialerId);
    const listener = IndexChannel.listener(listenerId);
    listener.takeHello(dialer.hello());
    dialer.takeHello(listener.hello());
    const json = Buffer.from(JSON.stringify({ peerId: "ab".repeat(16), entries: [] }));
    expect(() => announceFromPeer(listener.open(dialer.seal(json)), listener.remotePeerId())).toThrow(/didn't match its key/);
  });
});
