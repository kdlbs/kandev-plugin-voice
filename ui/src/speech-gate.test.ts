import { expect, it } from "vitest";
import { SpeechQueue } from "./speech-gate";

const block = (level: number) => new Float32Array(128).fill(level);

function next(queue: SpeechQueue, input?: Float32Array) {
  const output = new Float32Array(128);
  queue.process(input, output);
  return output[0];
}

it("keeps speech from before the connection and plays it in order", () => {
  const queue = new SpeechQueue();
  expect(next(queue, block(0.25))).toBe(0);
  expect(next(queue, block(0.5))).toBe(0);
  queue.sending = true;
  expect(next(queue, block(0.75))).toBe(0.25);
  expect(next(queue)).toBe(0.5);
  expect(queue.drained).toBe(false);
  queue.capturing = false;
  expect(next(queue, block(1))).toBe(0.75);
  expect(queue.drained).toBe(true);
  expect(next(queue)).toBe(0);
});

it("catches up by skipping silence, never speech", () => {
  const queue = new SpeechQueue();
  next(queue, block(0.5));
  for (let i = 0; i < 1000; i++) next(queue, block(0));
  for (let i = 0; i < 20; i++) next(queue, block(0.25));
  queue.sending = true;
  queue.capturing = false;
  const played: number[] = [];
  while (!queue.drained) played.push(next(queue)!);
  expect(played[0]).toBe(0.5);
  expect(played.filter((level) => level === 0.25)).toHaveLength(20);
  expect(played.length).toBeLessThan(150);
});

it("forgets the oldest audio rather than growing without limit", () => {
  const queue = new SpeechQueue();
  for (let i = 0; i < 12000; i++) next(queue, block(0.5));
  expect(queue.blocks.length).toBe(11250);
});

it("holds back everything said after a task switch, and nothing from before it", () => {
  const queue = new SpeechQueue();
  next(queue, block(0.25));
  queue.sending = true;
  expect(next(queue, block(0.25))).toBe(0.25);
  queue.hold();
  expect(next(queue, block(0.5))).toBe(0.25);
  expect(queue.held).toBe(false);
  expect(next(queue, block(0.5))).toBe(0);
  expect(queue.held).toBe(true);
  Object.assign(queue, { sending: true, holdAfter: undefined });
  expect(next(queue)).toBe(0.5);
  expect(next(queue)).toBe(0.5);
});
