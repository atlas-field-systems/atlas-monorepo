# Watch Scout move

Run `npm run exercise` from the repository root after `npm ci`. The exercise saves each connection’s JSON frames in order, labelled by direction, plus the HTTPS response and a copy of the Run log. No generated credentials are retained.

1. [North](G1.json) registers Scout and receives the first Position live, including zero altitude and heading.
2. [East](east.json) joins with that point current. Both clients see point two, which omits altitude and heading.
3. [West](west.json) joins with only point two. Its [HTTPS trail](trail.json) contains points one and two in measurement order. While West holds that result, its next WebSocket update brings point three.
4. Compare the three measurements with lines 4, 6 and 8 of the [Run log](2026-12-25T10:00:01.000Z.jsonl). The two Admin devices share a display name. Their connection entries distinguish them by device ID.

The [exercise](../../test/rover.test.js) checks the three independent shared clients and the recorded changes. Separate tests send requests directly to Core, drive the client with a controlled TLS server, check counter persistence and reverse measurement arrival order.
